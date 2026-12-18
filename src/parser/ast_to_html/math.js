(() => {
    "use strict";

    /*
        MATH

        Use Temml to parse LaTeX (both in block and inline math) to MathML, for rendering by browsers.
        DesertDown doesn't remove $ and $$ delimiters, so these need to be handled here.
        Errors, where reported by Temml, are shown with the original LaTeX source, rather than showing broken rendering.
        Trust is off for Temml.
        Without scripting enabled, the output is shown exactly as it would be without math rendering enabled.
    */

    // returns the number of backslashes that immediately precede the index passed in
    const getNumOfPrecedingBackslashes = (inputString, index) => {
        let count = 0;

        while (index - count > 0 && inputString.charCodeAt(index - count - 1) === 92) {
            count++;
        }

        return count;
    };

    // returns LaTeX content within math element (either block or inline), without the delimiters
    const getLatexInElem = (element, isBlock) => {
        const content = element.textContent;
        const delimiterLength = isBlock ? 2 : 1; // math blocks use $$ as delimiter, math inlines use $ as delimiter
        const closerStart = content.length - delimiterLength;

        const hasCloser =
            closerStart >= delimiterLength &&
            content.endsWith(isBlock ? "$$" : "$") &&
            getNumOfPrecedingBackslashes(content, closerStart) % 2 === 0; // if backslashes are in pairs (eg. $\\\\$ or $$\\\\$$), then they're escaped backslashes, meaning a closing dollar(s) is valid

        return content.slice(delimiterLength, hasCloser ? closerStart : content.length);
    };

    // where an error is made available by Temml, returns error message and position within the LaTeX that the error begins
    const getErrorDetails = (error) => {
        const message = error instanceof Error ? error.message : String(error);
        const [, reason, extract] = /^([^]*?) at (?:position \d+: \n|end of input: )([^]*)$/.exec(message) ?? [null, message, ""];

        return {
            reason: reason.trim(),
            position: error?.position ?? -1,
            // Temml counts whitespace after a command as part of it
            textAtFault: Array.from(extract.matchAll(/([^])\u0332/g), (match) => match[1]).join("").trimEnd(),
        };
    };

    // writes original input source into an element, with the part that's at fault marked
    // required as Temml empties element before parsing, so need to put original input text back in
    // latexStart is the offset that converts Temml's position into a position in sourceText
    const writeSourceWithError = (element, sourceText, latexStart, { position, textAtFault }) => {
        const start = latexStart + position;

        // if the error cannot be marked, it simply writes the source (plainly, no error styling), and returns
        // this can happen if there is no position, start is negative, there is no text at fault, or the text found at `start` is not the text at fault
        if (position < 0 || start < 0 || textAtFault === "" || !sourceText.startsWith(textAtFault, start)) {
            element.textContent = sourceText;
            return;
        }

        const location = document.createElement("span");
        location.className = "math-error-location";
        location.textContent = textAtFault;

        element.replaceChildren(sourceText.slice(0, start), location, sourceText.slice(start + textAtFault.length));
    };

    // appends the reason for an error to the end of an element (block or inline)
    const appendReason = (element, reason, isBlock) => {
        const reasonElement = document.createElement(isBlock ? "div" : "span");
        reasonElement.className = "math-error-reason";
        reasonElement.textContent = "Error: " + reason;

        // inline, the space allows for a line break before the reason
        element.append(isBlock ? "" : " ", reasonElement);
    };

    // get the elements that are marked as command blocks (via the code language declaration)
    const getCommandBlocks = [...document.querySelectorAll(".desert-down pre[data-language]")].filter(
        (element) => element.dataset.language.trim().toLowerCase() === "latex-commands" // neither case- nor leading/trailing whitespace- sensitive
    );

    // commands extracted from code blocks, and macros defined with \gdef, shared by all math blocks/inlines in the input
    // init to empty
    let commandsAndMacros = {};

    // returns the commands defined by the contents of command blocks
    // throwOnError is required, as commands that Temml doesn't support are otherwise skipped over silently
    const getCommands = (contents) =>
        // do NOT trust
        temml.definePreamble(contents.join("\n"), { trust: false, throwOnError: true });

    // for command errors - shows the error in the code block that it comes from
    const showErrorInCommandBlock = (commandBlockContent, error) => {
        const details = getErrorDetails(error);

        // not all errors report a position
        // so try accumulations of command blocks (the first, then the first with the second, and then concat the third, etc...) to find the first block which appending it gives the error
        const indexAtFault = commandBlockContent.findIndex((_, index) => {
            try {
                getCommands(commandBlockContent.slice(0, index + 1));
                return false;
            } catch (errorSoFar) {
                return getErrorDetails(errorSoFar).reason === details.reason;
            }
        });

        const contentStart = commandBlockContent.slice(0, indexAtFault).reduce((length, content) => length + content.length + 1, 0); // each of the code blocks before is followed by a newline
        const blockAtFault = getCommandBlocks[indexAtFault];

        blockAtFault.classList.add("math-error");
        writeSourceWithError(blockAtFault.firstElementChild, commandBlockContent[indexAtFault], -contentStart, details);
        appendReason(blockAtFault, details.reason, true);
    };

    // get input source text from within a command block element
    const getCommandBlockContents = getCommandBlocks.map((element) => element.textContent);

    try {
        // write into the above defined object
        commandsAndMacros = getCommands(getCommandBlockContents);

        // hide valid command blocks
        for (const element of getCommandBlocks) {
            element.hidden = true;
        }
    } catch (error) {
        showErrorInCommandBlock(getCommandBlockContents, error);
    }

    // use Temml
    for (const element of document.querySelectorAll(".desert-down .math-inline, .desert-down .math-block")) {
        const isBlock = element.classList.contains("math-block");
        const latex = getLatexInElem(element, isBlock);

        // nothing to render
        if (!/\S/.test(latex)) {
            continue;
        }

        // retain source in case of Temml error, as Temml empties the element prior to parsing
        const source = element.textContent;

        try {
            // do NOT trust
            temml.render(latex, element, { displayMode: isBlock, macros: commandsAndMacros, trust: false, throwOnError: true });
        } catch (error) {
            const details = getErrorDetails(error);

            element.classList.add("math-error");
            writeSourceWithError(element, source, isBlock ? 2 : 1, details);
            appendReason(element, details.reason, isBlock);
        }
    }

    /* fill in \ref and \eqref */
    for (const reference of document.querySelectorAll(".desert-down .tml-ref")) {
        try {
            temml.postProcess(reference.parentElement);
        } catch (error) {
            reference.textContent = "??";
            reference.classList.add("math-error-location");

            // href is # followed by the label
            const element = reference.closest(".math-inline, .math-block");
            const label = reference.getAttribute("href").slice(1);

            element.classList.add("math-error");
            appendReason(element, `No equation has the label '${label}'`, element.classList.contains("math-block"));
        }
    }
})();

(() => {
    "use strict";

    /*
        MATHS
        only present when the HTML document is written out with maths rendering enabled - the renderer itself knows nothing of Temml
        renders each inline maths span and maths block to MathML with Temml (whose script runs just before this one), which browsers render natively

        the renderer writes maths out as its source, delimiters included (eg. $x^2$, or the $$ lines around a block), so the delimiters are stripped here
        matching the parser, an inline closer is a $ that isn't straight after a \, and a block closer is a $$ after an even number of \s
        (maths left open at the end of its paragraph or the document has no closer)

        trust is off, so Temml refuses commands that could load anything, or set arbitrary attributes or styling (\includegraphics, \style, \class, \id, \data)
        commands defined in latex-commands code blocks (language is case-insensitive) are available to all the maths in the document, wherever the code blocks are
        the code blocks' contents are joined with newlines, and read by Temml as one preamble
        the code blocks are hidden, unless the preamble can't be parsed, in which case none of the commands are defined, and the code block at fault shows the error
        macros defined with \gdef persist from one piece of maths to the next, in document order
        maths Temml can't parse is left as its source, with the part at fault marked (where Temml gives it), and the error after it (below for a block, on the same line for inline maths)
        a \ref or \eqref to a label that no equation has is shown as ??, with the error after the maths it's in
        without scripts, the document is exactly as it would be without maths rendering
    */

    // returns the number of backslashes straight before the index passed in
    const backslashesBefore = (text, index) => {
        let count = 0;

        while (index - count > 0 && text.charCodeAt(index - count - 1) === 92) {
            count++;
        }

        return count;
    };

    // returns the LaTeX content for a math element (block or inline), without delimiters
    const getLatexInElem = (element, isBlock) => {
        const content = element.textContent;
        const delimiterLength = isBlock ? 2 : 1;
        const closerStart = content.length - delimiterLength;

        const hasCloser =
            closerStart >= delimiterLength &&
            content.endsWith(isBlock ? "$$" : "$") &&
            (isBlock
                ? backslashesBefore(content, closerStart) % 2 === 0
                : backslashesBefore(content, closerStart) === 0);

        return content.slice(delimiterLength, hasCloser ? closerStart : content.length);
    };

    // returns the reason for an error, and (where Temml gives it) the position and text of the part of the LaTeX that it's about
    // Temml's messages end with an extract of the LaTeX, in which each char of the part at fault is followed by a combining low line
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

    // writes source into an element, with the part that's at fault marked
    // latexStart is where the LaTeX that the error's position is relative to starts in the source (negative if before it)
    const writeSourceWithError = (element, source, latexStart, { position, textAtFault }) => {
        const start = latexStart + position;

        // the part at fault may not be in this source, eg. if it's in the definition of a command that the source uses
        if (position < 0 || start < 0 || textAtFault === "" || !source.startsWith(textAtFault, start)) {
            element.textContent = source;
            return;
        }

        const location = document.createElement("span");
        location.className = "math-error-location";
        location.textContent = textAtFault;

        element.replaceChildren(source.slice(0, start), location, source.slice(start + textAtFault.length));
    };

    // adds the reason for an error to the end of an element (block or inline)
    const appendReason = (element, reason, isBlock) => {
        const reasonElement = document.createElement(isBlock ? "div" : "span");
        reasonElement.className = "math-error-reason";
        reasonElement.textContent = "Error: " + reason;

        // inline, the space allows for a line break before the reason
        element.append(isBlock ? "" : " ", reasonElement);
    };

    // code blocks that define commands for use in maths
    // trimmed, as the parser retains whitespace after the language
    const commandBlocks = [...document.querySelectorAll(".desert-down pre[data-language]")].filter(
        (element) => element.dataset.language.trim().toLowerCase() === "latex-commands"
    );

    // commands from the code blocks, and macros defined with \gdef, shared by all the maths in the document
    // init to empty
    let macros = {};

    // returns the commands defined by code blocks' contents
    // throwOnError is required, as commands that Temml doesn't support are otherwise skipped over silently
    const getCommands = (contents) =>
        // do NOT trust
        temml.definePreamble(contents.join("\n"), { trust: false, throwOnError: true });

    // shows the error on the code block that it comes from
    const showCommandsError = (contents, error) => {
        const details = getErrorDetails(error);

        // not all errors have a position, so find the first code block that, with those before it, gives the same error
        const indexAtFault = contents.findIndex((_, index) => {
            try {
                getCommands(contents.slice(0, index + 1));
                return false;
            } catch (errorSoFar) {
                return getErrorDetails(errorSoFar).reason === details.reason;
            }
        });

        // each of the code blocks before is followed by a newline
        const contentStart = contents.slice(0, indexAtFault).reduce((length, content) => length + content.length + 1, 0);
        const blockAtFault = commandBlocks[indexAtFault];

        blockAtFault.classList.add("math-error");
        writeSourceWithError(blockAtFault.firstElementChild, contents[indexAtFault], -contentStart, details);
        appendReason(blockAtFault, details.reason, true);
    };

    const commandBlockContents = commandBlocks.map((element) => element.textContent);

    try {
        macros = getCommands(commandBlockContents);

        for (const element of commandBlocks) {
            element.hidden = true;
        }
    } catch (error) {
        showCommandsError(commandBlockContents, error);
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
            temml.render(latex, element, { displayMode: isBlock, macros, trust: false, throwOnError: true });
        } catch (error) {
            const details = getErrorDetails(error);

            element.classList.add("math-error");
            writeSourceWithError(element, source, isBlock ? 2 : 1, details);
            appendReason(element, details.reason, isBlock);
        }
    }

    /* fills in \ref and \eqref */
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

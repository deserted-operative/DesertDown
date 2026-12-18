(() => {
    "use strict";

    /*
        FOLDING
    */

    // get the level of a heading (1 to 6) if the element is a heading, or 0 if it's not
    const getHeadingLevel = (element) => {
        const tag = element.tagName;
        const digit = tag.charCodeAt(1) - 48; // tags are h1, h2, h3, h4, h5, h6 - so inspect second digit

        return tag.length === 2 && tag.charCodeAt(0) === 72 && digit >= 1 && digit <= 6 ? digit : 0;
    };

    // paragraphs consisting of blank lines considered as spacing rather than content
    const isBlank = (element) =>
        element.tagName === "P" && element.childElementCount === 0 && !/\S/.test(element.textContent);

    // hidden elements (ie. latex command blocks, when math rendering is enabled) have nothing to fold
    const hasNothingToFold = (element) => element.hidden || isBlank(element);

    // takes an element, returns true if there's (non-whitespace) content at or after it and before the end or next heading of a level higher than what's passed in
    const hasContentFrom = (element, level) => {
        for (; element !== null; element = element.nextElementSibling) {
            // getHeadingLevel will return 0 for not a (valid) heading
            const elementLevel = getHeadingLevel(element);

            if (elementLevel !== 0 && elementLevel <= level) {
                return false;
            }

            // ignore whitespace and hidden elements (ie. latex command blocks)
            if (!hasNothingToFold(element)) {
                return true;
            }
        }

        return false;
    };

    // returns the last element in a given heading section that isn't blank or hidden (or null if there isn't one)
    const lastContentInSection = (heading) => {
        const level = getHeadingLevel(heading);
        let lastContent = null;

        for (let element = heading.nextElementSibling; element !== null; element = element.nextElementSibling) {
            const elementLevel = getHeadingLevel(element);

            if (elementLevel !== 0 && elementLevel <= level) {
                break;
            }

            if (!hasNothingToFold(element)) {
                lastContent = element;
            }
        }

        return lastContent;
    };

    // returns the first block of a list item (after any checkbox), or null if it has none
    const firstBlockOfListItem = (listItem) => {
        const firstBlock = listItem.firstElementChild;

        // ternary to deal with checkboxes
        return firstBlock !== null && firstBlock.tagName === "INPUT" ? firstBlock.nextElementSibling : firstBlock;
    };

    // returns whether a list item's first block is a paragraph with continuations (ie. a line after the first that isn't blank)
    const hasContinuations = (firstBlock) => firstBlock.tagName === "P" && /\n\s*\S/.test(firstBlock.textContent);

    /*
        returns the last of the indent blocks straight after a list block (null if there aren't any)
        (required as indented blocks within list items aren't placed within the HTML list item elements, so need to be collected)
        
        blank lines between indent blocks are considered nested content, but those after the last aren't, as they aren't indented
    */
    const lastIndentAfterList = (list) => {
        let lastIndent = null;

        for (let node = list.nextSibling; node !== null; node = node.nextSibling) {
            if (node.nodeType === Node.COMMENT_NODE) {
                // folding break terminates nested content
                if (node.data === "folding break") {
                    break;
                }

                continue;
            }

            if (node.nodeType !== Node.ELEMENT_NODE) {
                continue;
            }

            if (node.tagName === "DIV" && node.classList.contains("indent")) {
                lastIndent = node;
            } else if (!isBlank(node)) {
                break;
            }
        }

        return lastIndent;
    };

    // takes a list item, finds the list block, runs the above function
    const lastIndentAfterListItem = (listItem) =>
        listItem.nextElementSibling === null ? lastIndentAfterList(listItem.parentElement) : null;

    // takes an element (or some text that it wraps in a span) and some styling, and then applies that styling to the element
    const markNode = (node, className) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
            node.classList.add(className);
        } else if (node.nodeType === Node.TEXT_NODE) {
            const wrapper = document.createElement("span");

            wrapper.className = className;
            node.replaceWith(wrapper);
            wrapper.append(node);
        }
    };

    // from a node in a paragraph, apply styling to every node either after or before that node in the paragraph
    const markOutwards = (paragraph, node, forwards, className) => {
        let parent = node.parentNode;

        for (; ;) {
            // either working backwards or forwards, mark all siblings with the styling supplied
            while (node !== null) {
                const next = forwards ? node.nextSibling : node.previousSibling;

                markNode(node, className);
                node = next;
            }

            // if the parent is (either by passed in, or by update below) to the paragraph node, break
            // in the forwards direction, this will mean that up to the end of the block will have been styled
            // in the backwards direction, this will mean that back to the start of the block will have been styled
            if (parent === paragraph) {
                break;
            }

            // move up a level, if nested
            node = forwards ? parent.nextSibling : parent.previousSibling;
            parent = parent.parentNode;
        }
    };

    // store paragraphs which have had styling added to them
    // set -> a value can only occur once in the set
    // weak -> references to objects held in the set are held weakly, meaning that if no other references to a value stored in the set exists, the value can be GC'd
    const markedParagraphs = new WeakSet();

    // take a paragraph, and apply folding styling to all continuations, so folding captures those subsequent lines
    const markContinuations = (paragraph) => {
        // if already styled, don't do anything further
        if (markedParagraphs.has(paragraph)) {
            return;
        }

        // add paragraph to set
        markedParagraphs.add(paragraph);

        // walk forward from position given by `paragraph` until a newline character
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        let newlineIndex = -1;

        while (walker.nextNode() !== null && (newlineIndex = walker.currentNode.data.indexOf("\n")) === -1) { }

        // nothing to mark if no newline char found
        if (newlineIndex === -1) {
            return;
        }

        // mark everything in this paragraph after the newline as foldable
        markOutwards(paragraph, walker.currentNode.splitText(newlineIndex), true, "dd-fold-rest");
    };

    // return -1 if there are no trailing blank lines in a paragraph
    // if there are trailing blank lines in a paragraph, return the index of the start of the first trailing blank line
    const getTrailingBlankLinesOffset = (paragraph) => {
        const text = paragraph.textContent;
        const lastLineEnd = text.indexOf("\n", text.trimEnd().length);

        // return -1 if there are no trailing blank lines
        // return the index of where the first trailing blank line starts if there are trailing blank lines
        return lastLineEnd !== -1 && lastLineEnd + 1 < text.length ? lastLineEnd + 1 : -1;
    };

    const leadMarkedParagraphs = new WeakSet();

    // mark the leading section of a paragraph - ie. everything before its trailing blank lines
    // this allows the content to be hiddden, with the blank lines left to show, un-folded.
    const markLead = (paragraph, offset) => {
        if (leadMarkedParagraphs.has(paragraph)) {
            return;
        }

        // add to above defined set
        leadMarkedParagraphs.add(paragraph);

        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        let nodeStart = 0;

        while (walker.nextNode() !== null && nodeStart + walker.currentNode.length < offset) {
            nodeStart += walker.currentNode.length;
        }

        const leadEnd = walker.currentNode;

        if (offset - nodeStart < leadEnd.length) {
            leadEnd.splitText(offset - nodeStart);
        }

        markOutwards(paragraph, leadEnd, false, "dd-fold-lead");
    };

    // fold the last content element in a folded section, but keep trailing blank lines visible
    const hideLastContent = (element) => {
        const offset = element.tagName === "P" ? getTrailingBlankLinesOffset(element) : -1;

        if (offset === -1) {
            element.classList.add("dd-fold-hidden");
            return;
        }

        markLead(element, offset);
        element.classList.add("dd-fold-keep-trail");
    };

    // handle creating tooltip labels for hover-over on toggle buttons
    const LABEL_TEXT_MAX_LENGTH = 80;
    const getToggleLabel = (action, text) => {
        const line = text.split("\n", 1)[0].replace(/\s+/g, " ").trim();

        if (line === "") {
            return action;
        }

        return action + ": " + (line.length > LABEL_TEXT_MAX_LENGTH ? line.slice(0, LABEL_TEXT_MAX_LENGTH - 1).trimEnd() + "\u2026" : line);
    };

    // creates a toggle element (with the kind of toggle - heading, list-item, calllut - supplied), and returns it
    // caller is responsible for inserting into correct position in HTML
    const createToggle = (kind, label) => {
        const toggle = document.createElement("button");

        toggle.type = "button";
        toggle.className = "dd-fold dd-fold-" + kind;
        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("aria-expanded", "true");

        return toggle;
    };

    // toggle heading section between folded and un-folded
    const toggleHeading = (heading, shouldFold) => {
        // if un-folded, fold all elements captured by heading
        if (shouldFold) {
            // get last element captured by the heading
            const lastContent = lastContentInSection(heading);

            // fold each element
            for (let element = heading.nextElementSibling; element !== null; element = element.nextElementSibling) {
                if (element === lastContent) {
                    hideLastContent(element);
                    break;
                }

                element.classList.add("dd-fold-hidden");
            }

            return;
        }

        /*
            If here, currently folded
            Hence, need to un-fold
        */

        // get level of heading - will use to walk siblings until next heading of same or higher level
        const level = getHeadingLevel(heading);

        // used to handle nested folds
        let hiddenUntil = null;

        // walk siblings
        for (let element = heading.nextElementSibling; element !== null; element = element.nextElementSibling) {
            // if hiddenUtil is set, there's a nested fold to deal with
            if (hiddenUntil !== null) {
                // leave nodes alone until we reach the one hiddenUtil points to
                // (hence the `continue` below)

                if (element === hiddenUntil) {
                    // element belongs to a nested fold, un-hide and then re-apply the hide styling
                    // need to do this to ensure blank lines fold correctly
                    element.classList.remove("dd-fold-hidden");
                    hideLastContent(element);

                    // reset hiddenUtil
                    hiddenUntil = null;
                }

                continue;
            }

            /*
                general case of un-folding
            */

            // check element level for the termination condition of next equivalent or higher heading level
            const elementLevel = getHeadingLevel(element);

            // test that termination criterion
            if (elementLevel !== 0 && elementLevel <= level) {
                break;
            }

            // remove folding styling
            element.classList.remove("dd-fold-hidden", "dd-fold-keep-trail");

            // handle nested-folds
            if (elementLevel !== 0 && element.classList.contains("dd-folded")) {
                hiddenUntil = lastContentInSection(element);
            }
        }
    };

    // looks at which elements are foldable for this document (where some (or all) of headings, callouts, list-items) can be enabled for folding
    const canKindBeFolded = (root, kind) => {
        // gets list (which will be a sublist of [headings, list-items, callouts]) of elements which can be folded in this document
        // may be empty for nothing allowed to fold
        const kinds = root.getAttribute("data-dd-fold");

        return kinds === null || kinds.split(/\s+/).includes(kind);
    };

    // set up folding styling and scripting on the document
    const setUpFolding = (root) => {
        // if heading folding is enabled, get all headings
        // if not, empty list skips processing
        for (const heading of canKindBeFolded(root, "headings") ? root.querySelectorAll("h1,h2,h3,h4,h5,h6") : []) {
            // get element above heading
            const parent = heading.parentElement;

            // if heading is the first element in a list item, then the folding prerogative belongs to the list item, not the heading
            if (parent.tagName === "LI" && firstBlockOfListItem(parent) === heading) {
                continue;
            }

            // only apply folding if there's actually content in the section implied by the heading
            if (hasContentFrom(heading.nextElementSibling, getHeadingLevel(heading))) {
                heading.prepend(createToggle("heading", getToggleLabel("Toggle section", heading.textContent)));
            }
        }

        // if list item folding is enabled, get all list items
        // if not, empty list skips processing
        for (const listItem of canKindBeFolded(root, "list-items") ? root.querySelectorAll("li") : []) {
            // get first block in list item
            const firstBlock = firstBlockOfListItem(listItem);

            // if the list item spans multiple lines, then it's eligible for folding
            if (
                firstBlock !== null &&
                (hasContinuations(firstBlock) ||
                    hasContentFrom(firstBlock.nextElementSibling, 0) ||
                    lastIndentAfterListItem(listItem) !== null)
            ) {
                // make the toggle
                const toggle = createToggle("list-item", getToggleLabel("Toggle list item", firstBlock.textContent));

                // handle if it's a numbered list item
                if (listItem.parentElement.tagName === "OL") {
                    toggle.setAttribute("data-marker", (listItem.getAttribute("value") ?? "") + ".");
                }

                // insert the toggle
                firstBlock.before(toggle);
            }
        }

        // if callout folding is enabled, get all callouts that have both titles and content (as only those can be folded - trying to fold a callout without a title wouldn't work, as there'd be nothing to leave as a stub to unfold)
        // if not, empty list skips processing
        for (const title of canKindBeFolded(root, "callouts") ? root.querySelectorAll(".callout > .callout-title") : []) {
            if (hasContentFrom(title.nextElementSibling, 0)) {
                title.prepend(createToggle("callout", getToggleLabel("Toggle callout", title.textContent)));
            }
        }

        // bind listener for folding toggle clicks
        root.addEventListener("click", (event) => {
            const toggle = event.target;

            // guard for clicks on elements that aren't toggles
            if (!(toggle instanceof HTMLButtonElement) || !toggle.classList.contains("dd-fold")) {
                return;
            }

            // get whether the click should fold the element or not
            const shouldFold = toggle.getAttribute("aria-expanded") === "true";
            toggle.setAttribute("aria-expanded", shouldFold ? "false" : "true"); // issue the toggle

            // if it's a heading:
            if (toggle.classList.contains("dd-fold-heading")) {
                const heading = toggle.parentElement;

                heading.classList.toggle("dd-folded", shouldFold);
                toggleHeading(heading, shouldFold);
            }
            // if it's a list item:
            else if (toggle.classList.contains("dd-fold-list-item")) {
                if (shouldFold) {
                    const firstBlock = toggle.nextElementSibling;

                    if (hasContinuations(firstBlock)) {
                        markContinuations(firstBlock);
                    }
                }

                const listItem = toggle.parentElement;

                listItem.classList.toggle("dd-folded", shouldFold);

                // trailing indents need handling, as they belong to the list item, but aren't put in the list in the HTML
                const lastIndent = lastIndentAfterListItem(listItem);

                if (lastIndent !== null) {
                    for (let element = listItem.parentElement.nextElementSibling; ; element = element.nextElementSibling) {
                        element.classList.toggle("dd-fold-after-list", shouldFold);

                        if (element === lastIndent) {
                            break;
                        }
                    }
                }
            }
            // if it's a callout:
            else {
                toggle.parentElement.parentElement.classList.toggle("dd-folded", shouldFold);
            }
        });
    };

    // apply the setup
    for (const root of document.querySelectorAll(".desert-down")) {
        setUpFolding(root);
    }
})();

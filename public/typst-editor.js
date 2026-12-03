// Click-to-activate CodeMirror editing for the Typst fields wrapped by typst-highlight.js.
//
// Each field stays a plain textarea/input with its highlight overlay until it gets focus. Then a
// CodeMirror editor covers it, writing every change back to the field and firing `input`, so the
// handlers already attached to the field keep working unchanged. Only one editor exists at a time:
// when focus moves elsewhere in the app it is destroyed along with its cursors and undo history.
// Switching to another window does not count as leaving.

let activeTypstEditor = null;

const TYPST_EDITOR_LANGUAGE_DATA = {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", '"', "$"] },
};

const typstEditorMarkCache = new Map();
function typstEditorMark(cls) {
    if (!typstEditorMarkCache.has(cls)) typstEditorMarkCache.set(cls, CM.Decoration.mark({ class: cls }));
    return typstEditorMarkCache.get(cls);
}

// Flatten Prism's nested tokens into `{from, to, cls}` ranges using the same `token <type>` classes
// as the inactive overlay, so both look identical.
function collectPrismRanges(tokens, offset, out) {
    let pos = offset;
    for (const token of tokens) {
        if (typeof token === "string") {
            pos += token.length;
            continue;
        }
        const start = pos;
        const aliases = token.alias ? [].concat(token.alias) : [];
        if (Array.isArray(token.content)) collectPrismRanges(token.content, start, out);
        else if (token.content && typeof token.content === "object") collectPrismRanges([token.content], start, out);
        pos = start + token.length;
        if (pos > start) out.push({ from: start, to: pos, cls: ["token", token.type, ...aliases].join(" ") });
    }
}

// Mirrors renderTypstHighlightHtml: deduction markers are lifted out before Prism sees the text.
function typstEditorDecorations(field, text) {
    const language = field.dataset.typstMode === "code" ? "typst-code" : "typst";
    const grammar = window.Prism && Prism.languages && Prism.languages[language];
    const ranges = [];
    const addGap = (from, to) => {
        if (grammar && to > from) collectPrismRanges(Prism.tokenize(text.slice(from, to), grammar), from, ranges);
    };
    if (field.dataset.feedbackDeductions === "1") {
        let cursor = 0;
        for (const m of text.matchAll(new RegExp(FEEDBACK_DEDUCTION_SOURCE, "g"))) {
            addGap(cursor, m.index);
            ranges.push({ from: m.index, to: m.index + m[0].length, cls: "feedback-deduction" });
            cursor = m.index + m[0].length;
        }
        addGap(cursor, text.length);
    } else {
        addGap(0, text.length);
    }
    return CM.Decoration.set(ranges.map((r) => typstEditorMark(r.cls).range(r.from, r.to)), true);
}

function typstHighlightPlugin(field) {
    return CM.ViewPlugin.define(
        (view) => ({
            decorations: typstEditorDecorations(field, view.state.doc.toString()),
            update(update) {
                if (update.docChanged) this.decorations = typstEditorDecorations(field, update.state.doc.toString());
            },
        }),
        { decorations: (plugin) => plugin.decorations },
    );
}

// Single-line fields: Enter does nothing and pasted line breaks become spaces.
const typstEditorSingleLine = () => [
    CM.Prec.highest(CM.keymap.of([{ key: "Enter", run: () => true }, { key: "Mod-Enter", run: () => true }])),
    CM.EditorState.transactionFilter.of((tr) => {
        if (!tr.docChanged || tr.newDoc.lines === 1) return tr;
        const text = tr.newDoc.toString();
        const changes = [];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
            changes.push({ from: i, to: i + 1, insert: " " });
        }
        return [tr, { changes, sequential: true }];
    }),
];

const typstEditorTheme = () => CM.EditorView.theme({
    "&": {
        boxSizing: "border-box",
        border: "1px solid var(--border-input)",
        borderRadius: "4px",
        background: "var(--bg-input)",
        color: "var(--text)",
        fontSize: "0.9rem",
    },
    "&.cm-focused": { outline: "2px solid rgba(14, 165, 233, 0.6)", outlineOffset: "-1px" },
    ".cm-scroller": {
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        lineHeight: "1.4",
        minHeight: "0",
        overflow: "auto",
    },
    ".cm-content": { padding: "8px 10px", caretColor: "var(--text)" },
    ".cm-line": { padding: "0" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
    ".cm-selectionBackground": { background: "rgba(14, 165, 233, 0.2) !important" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
        background: "rgba(14, 165, 233, 0.35) !important",
    },
    ".cm-selectionMatch": { background: "rgba(250, 204, 21, 0.3)" },
    "&.cm-focused .cm-matchingBracket": { background: "rgba(14, 165, 233, 0.25)", outline: "1px solid rgba(14, 165, 233, 0.6)" },
    "&.cm-focused .cm-nonmatchingBracket": { background: "rgba(220, 38, 38, 0.25)" },
    "&.cm-tooltip, .cm-tooltip": {
        background: "var(--bg-elevated)",
        color: "var(--text)",
        border: "1px solid var(--border)",
    },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { background: "rgba(14, 165, 233, 0.35)", color: "var(--text)" },
    ".cm-completionDetail": { color: "var(--text-muted)", fontStyle: "normal" },
    ".cm-placeholder": { color: "var(--muted, #888)" },
    ".cm-panels": { background: "var(--bg-muted)", color: "var(--text)" },
    ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
    ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
    ".cm-searchMatch": { background: "rgba(250, 204, 21, 0.35)", outline: "1px solid rgba(202, 138, 4, 0.6)" },
    ".cm-searchMatch.cm-searchMatch-selected": { background: "rgba(249, 115, 22, 0.45)" },
    ".cm-textfield": { background: "var(--bg-input)", color: "var(--text)", border: "1px solid var(--border-input)" },
    "&.is-input": { height: "32px" },
    "&.is-input .cm-scroller": { lineHeight: "22px", overflowY: "hidden", scrollbarWidth: "none" },
    "&.is-input .cm-scroller::-webkit-scrollbar": { display: "none" },
    "&.is-input .cm-content": { padding: "4px 8px" },
});

// Tab indents at the cursor, or indents every selected line.
function insertIndent(view) {
    const { state } = view;
    if (state.selection.ranges.some((r) => !r.empty)) return CM.indentMore(view);
    view.dispatch(state.replaceSelection(state.facet(CM.indentUnit)), { scrollIntoView: true, userEvent: "input" });
    return true;
}

// Only in the Assignment Builder: name suggestions, which Enter or Tab accepts. Otherwise Tab indents
// instead of moving to the next field.
function typstEditorBuilderExtras(field) {
    if (!field.closest("#builder-sec")) return [];
    return [
        CM.autocompletion({ override: [typstCompletionSource(field, builderCompletionVars)], icons: false }),
        CM.Prec.highest(CM.keymap.of([{ key: "Tab", run: (view) => CM.acceptCompletion(view) || insertIndent(view), shift: CM.indentLess }])),
        CM.tooltips({ parent: document.body }), // the editor's own box would clip the list
    ];
}

const typstEditorSearchKeys = new Set(["Mod-f", "F3", "Mod-g", "Mod-Alt-g", "Escape"]);

function typstEditorExtensions(field, multiline, onChange) {
    return [
        CM.history(),
        CM.drawSelection(),
        CM.dropCursor(),
        CM.highlightSpecialChars(),
        CM.EditorState.allowMultipleSelections.of(true),
        // VS Code: Alt+click adds a cursor, Shift+Alt+drag selects a column.
        CM.EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
        CM.rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey }),
        typstEditorBuilderExtras(field), // before the single-line keys, which also bind Enter
        CM.closeBrackets(),
        CM.bracketMatching(),
        CM.highlightSelectionMatches(),
        CM.EditorState.tabSize.of(2),
        CM.indentUnit.of("  "),
        CM.EditorState.languageData.of(() => [TYPST_EDITOR_LANGUAGE_DATA]),
        multiline ? CM.search({ top: true }) : [],
        CM.keymap.of([
            ...CM.closeBracketsKeymap,
            { key: "Mod-l", run: CM.selectLine, preventDefault: true },
            ...CM.defaultKeymap,
            ...(multiline ? CM.searchKeymap : CM.searchKeymap.filter((b) => !typstEditorSearchKeys.has(b.key))),
            ...CM.historyKeymap,
        ]),
        multiline ? CM.EditorView.lineWrapping : typstEditorSingleLine(),
        field.placeholder ? CM.placeholder(field.placeholder) : [],
        CM.EditorView.editorAttributes.of({ class: multiline ? "typst-cm is-textarea" : "typst-cm is-input" }),
        CM.EditorView.contentAttributes.of({
            spellcheck: field.spellcheck ? "true" : "false",
            autocorrect: "off",
            autocapitalize: "off",
            "aria-label": field.getAttribute("aria-label") || field.placeholder || "Typst",
        }),
        typstEditorTheme(),
        typstHighlightPlugin(field),
        CM.EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange(update);
        }),
    ];
}

// The field the active editor stands in for, when the editor has focus. Lets code that compares
// `document.activeElement` against fields (e.g. the grading Tab cycle) see the field instead.
function activeTypstEditorField() {
    const ed = activeTypstEditor;
    return ed && ed.view.hasFocus ? ed.field : null;
}

function deactivateTypstEditor() {
    const ed = activeTypstEditor;
    if (!ed) return;
    activeTypstEditor = null;
    const { field, view, wrap, valueAtStart, resizable } = ed;
    delete field.value;
    delete field.focus;
    if (resizable && view.dom.style.height) field.style.height = view.dom.style.height;
    const scrollTop = view.scrollDOM.scrollTop;
    view.destroy();
    wrap.classList.remove("is-editing");
    field.dispatchEvent(new Event("typst-highlight-sync"));
    field.scrollTop = scrollTop;
    // What a native field fires when it loses focus, for handlers (and the Typst check) that wait for it.
    if (field.value !== valueAtStart) field.dispatchEvent(new Event("change", { bubbles: true }));
    field.dispatchEvent(new FocusEvent("blur"));
}

function activateTypstEditor(field) {
    if (!window.CM) return;
    if (activeTypstEditor && activeTypstEditor.field === field) return;
    deactivateTypstEditor();
    const wrap = field.closest(".typst-highlight-wrap");
    if (!wrap || !field.isConnected) return;

    const multiline = field.tagName === "TEXTAREA";
    const valueDesc = Object.getOwnPropertyDescriptor(
        multiline ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
        "value",
    );
    const getValue = () => valueDesc.get.call(field);
    const value = getValue();
    const clamp = (n) => Math.max(0, Math.min(value.length, Number(n) || 0));
    const start = clamp(field.selectionStart);
    const end = clamp(field.selectionEnd);
    const backward = field.selectionDirection === "backward";
    const fieldHeight = field.offsetHeight;
    const resizable = multiline && getComputedStyle(field).resize !== "none";

    let applyingFieldValue = false;
    const onChange = (update) => {
        if (applyingFieldValue) return;
        valueDesc.set.call(field, update.state.doc.toString());
        field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const view = new CM.EditorView({
        state: CM.EditorState.create({
            doc: value,
            selection: CM.EditorSelection.single(backward ? end : start, backward ? start : end),
            extensions: typstEditorExtensions(field, multiline, onChange),
        }),
        parent: wrap,
    });
    if (multiline) {
        view.dom.style.minHeight = `${fieldHeight}px`;
        // Fixed-height fields scroll past a cap; auto-growing ones (grading feedback) just grow.
        if (resizable) {
            view.dom.style.maxHeight = `max(60vh, ${fieldHeight}px)`;
            view.dom.style.resize = "vertical";
        }
    }
    wrap.classList.add("is-editing");

    // Code that sets `field.value` or calls `field.focus()` while the editor is up (feedback
    // templates, the template modal) reaches the editor instead of the hidden field.
    Object.defineProperty(field, "value", {
        configurable: true,
        get: getValue,
        set(v) {
            valueDesc.set.call(field, v);
            const text = getValue();
            if (view.state.doc.toString() === text) return;
            applyingFieldValue = true;
            try {
                view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
            } finally {
                applyingFieldValue = false;
            }
        },
    });
    field.focus = () => view.focus();

    activeTypstEditor = { field, view, wrap, valueAtStart: value, resizable };
    view.scrollDOM.scrollTop = field.scrollTop;
    view.focus();
    view.dispatch({ effects: CM.EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest" }) });

    view.dom.addEventListener("focusout", () => {
        setTimeout(() => {
            if (!activeTypstEditor || activeTypstEditor.view !== view) return;
            if (view.dom.contains(document.activeElement)) return;
            if (!document.hasFocus()) return; // switched windows; keep editing when they come back
            deactivateTypstEditor();
        }, 0);
    });
}

// Coming back to the window by clicking somewhere else should still end the edit.
window.addEventListener("focus", () => {
    setTimeout(() => {
        const ed = activeTypstEditor;
        if (ed && !ed.view.dom.contains(document.activeElement)) deactivateTypstEditor();
    }, 0);
});

function attachTypstEditor(field) {
    if (!field || field.dataset.typstEditor === "1") return;
    field.dataset.typstEditor = "1";
    // A click focuses the field before the caret lands, so wait for the button to come up to read
    // the clicked (or drag-selected) position. Keyboard and programmatic focus activate at once.
    let pointerDown = false;
    field.addEventListener("mousedown", () => {
        pointerDown = true;
        window.addEventListener("mouseup", () => { pointerDown = false; }, { once: true });
    });
    field.addEventListener("focus", () => {
        if (!pointerDown) {
            activateTypstEditor(field);
            return;
        }
        window.addEventListener("mouseup", () => {
            if (document.activeElement === field) activateTypstEditor(field);
        }, { once: true });
    });
}

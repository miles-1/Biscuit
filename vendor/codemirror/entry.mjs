// Source for public/codemirror.js, which exposes these as `window.CM`.
// Rebuild after changing this file or the package versions: `npm install && npm run build`.
export { EditorState, EditorSelection, Prec, StateEffect } from "@codemirror/state";
export {
    EditorView,
    Decoration,
    ViewPlugin,
    keymap,
    drawSelection,
    dropCursor,
    rectangularSelection,
    crosshairCursor,
    highlightSpecialChars,
    placeholder,
    tooltips,
} from "@codemirror/view";
export { defaultKeymap, history, historyKeymap, indentLess, indentMore, selectLine } from "@codemirror/commands";
export { bracketMatching, indentUnit } from "@codemirror/language";
export { searchKeymap, highlightSelectionMatches, search } from "@codemirror/search";
export { autocompletion, acceptCompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";

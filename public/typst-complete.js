// Name suggestions for the Typst fields in the Assignment Builder (used by typst-editor.js).
// The names come from `typst eval 'dictionary(std).keys().join(" ")'`, and the same for `calc`.

const TYPST_STD_NAMES = "bool int float str label bytes content array dictionary function arguments type module regex selector datetime decimal symbol duration version path repr panic assert eval plugin target calc sys document par parbreak strong emph list enum terms link title heading divider figure quote footnote outline ref cite bibliography table numbering text linebreak smartquote sub super underline overline strike highlight smallcaps raw lower upper lorem length angle ratio relative fraction direction alignment page pagebreak v h box block stack grid columns colbreak place align pad repeat move scale rotate skew hide measure layout color gradient tiling stroke image line rect square ellipse circle polygon curve location counter state metadata here query locate read csv json toml yaml cbor xml emoji sym math pdf black gray silver white navy blue aqua teal eastern purple fuchsia maroon red orange yellow olive green lime luma oklab oklch rgb cmyk range ltr rtl ttb btt start left center right end top horizon bottom".split(" ");
const TYPST_CALC_NAMES = "abs pow exp sqrt root sin cos tan asin acos atan atan2 sinh cosh tanh asinh acosh atanh log ln erf fact perm binom gcd lcm floor ceil trunc fract round clamp min max even odd rem div-euclid rem-euclid quo norm inf pi tau e".split(" ");
const TYPST_KEYWORDS = "let set show if else for while in not and or return break continue context import include as none auto true false".split(" ");

// Whether the end of `text` is somewhere a variable name can go: after `#` or inside code, but not in
// prose, math, strings, comments or raw text. An approximation of Typst's parser, not a full one.
function typstAcceptsName(text, isCode) {
    // Frames: "markup" | "math" | "code" (until `close`) | "hash" (code after `#`, with no closing mark).
    const stack = [{ mode: isCode ? "code" : "markup", close: null }];
    const closers = { "(": ")", "{": "}", "[": "]" };
    const match = (re, at) => {
        re.lastIndex = at;
        const m = re.exec(text);
        return m ? m[0] : "";
    };
    const open = (c) => stack.push({ mode: c === "[" ? "markup" : "code", close: closers[c] });
    let i = 0;
    while (i < text.length) {
        const top = stack[stack.length - 1];
        const c = text[i];
        const inCode = top.mode === "code" || top.mode === "hash";

        const isLink = !inCode && text[i - 1] === ":";
        if (text.startsWith("//", i) && !isLink) {
            const end = text.indexOf("\n", i);
            if (end < 0) return false;
            i = end;
            continue;
        }
        if (text.startsWith("/*", i)) {
            const end = text.indexOf("*/", i + 2);
            if (end < 0) return false;
            i = end + 2;
            continue;
        }
        if (c === "`" && top.mode !== "math") {
            const ticks = match(/`+/y, i);
            if (ticks.length !== 2) {
                const end = text.indexOf(ticks, i + ticks.length);
                if (end < 0) return false;
                i = end;
            }
            i += ticks.length;
            continue;
        }
        if (c === '"' && top.mode !== "markup") {
            const string = match(/"(?:[^"\\]|\\[\s\S])*"/y, i);
            if (!string) return false;
            i += string.length;
            if (top.mode === "hash") top.started = true;
            continue;
        }

        if (top.mode === "hash" && !top.statement) {
            // `#name`, then any run of `.field`, `(args)` and `[content]`.
            const word = match(top.started ? /\.[A-Za-z_][\w-]*/y : /[A-Za-z_][\w-]*|\d[\w.%]*/y, i);
            if (!top.started && TYPST_KEYWORDS.includes(word) && !/^(none|auto|true|false)$/.test(word)) {
                top.statement = true;
                top.endsWithBlock = /^(if|for|while|context)$/.test(word);
                i += word.length;
            } else if (word) {
                top.started = true;
                i += word.length;
            } else if (c === "(" || c === "[" || (c === "{" && !top.started)) {
                top.started = true;
                open(c);
                i++;
            } else if (c === "$" && !top.started) {
                top.started = true;
                stack.push({ mode: "math", close: "$" });
                i++;
            } else if (c === "." && i === text.length - 1 && top.started) {
                return true;
            } else {
                stack.pop();
            }
            continue;
        }
        // A statement such as `#let x = 1` ends with its line, or with the content block it is in.
        if (top.mode === "hash" && (c === "\n" || c === ";" || c === stack[stack.length - 2].close)) {
            stack.pop();
            if (c === ";") i++;
            continue;
        }
        if (c === top.close) {
            stack.pop();
            i++;
            const parent = stack[stack.length - 1];
            if (parent && parent.mode === "hash" && parent.endsWithBlock && (c === "]" || c === "}") && !match(/\s*else\b/y, i)) {
                stack.pop();
            }
            continue;
        }
        if (inCode) {
            if (c in closers) open(c);
            else if (c === "$") stack.push({ mode: "math", close: "$" });
            i++;
            continue;
        }
        if (c === "\\") {
            i += 2;
        } else if (c === "#") {
            stack.push({ mode: "hash" });
            i++;
        } else {
            if (c === "$") stack.push({ mode: "math", close: "$" });
            else if (c === "[" && top.mode === "markup") open(c);
            i++;
        }
    }
    const mode = stack[stack.length - 1].mode;
    return mode === "code" || mode === "hash";
}

// `getVars` returns the `{label, detail}` variables this field can use.
function typstCompletionSource(field, getVars) {
    return (context) => {
        const before = context.state.doc.sliceString(0, context.pos);
        const [, owner, word] = /(?:([A-Za-z_][\w-]*)\.)?([A-Za-z_][\w-]*)?$/.exec(before);
        if (!owner && !word && !context.explicit && !before.endsWith("#")) return null;
        if (owner && owner !== "calc") return null; // fields of other values are not known
        const from = context.pos - (word || "").length;
        if (!owner && /\w$/.test(before.slice(0, from))) return null; // the unit in `2em`
        // A preceding `.` that is not a spread (`..`) is a field access, as in `f().name` or `1.5em`.
        if (!owner && /(^|[^.])\.$/.test(before.slice(0, from))) return null;
        if (!typstAcceptsName(before, field.dataset.typstMode === "code")) return null;

        const options = new Map();
        const add = (label, detail, boost) => {
            if (!options.has(label)) options.set(label, { label, detail, boost });
        };
        if (owner) {
            TYPST_CALC_NAMES.forEach((name) => add(name, "calc"));
        } else {
            getVars(field).forEach((v) => add(v.label, v.detail, 50));
            TYPST_STD_NAMES.forEach((name) => add(name, "Typst"));
            TYPST_KEYWORDS.forEach((name) => add(name, "keyword", -10));
        }
        // Nothing left to complete, so Enter should go back to making a new line.
        if (word && options.has(word) && !context.explicit) return null;
        return { from, options: [...options.values()] };
    };
}

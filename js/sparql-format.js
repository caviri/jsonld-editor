/**
 * sparql-format.js
 * prettySparql(query): a SPARQL query laid out over several lines, one pattern per
 * line, indented by its braces, with the keywords in capitals. It only moves white
 * space and the case of keywords: IRIs, strings, names and comments are kept as
 * written. A query it cannot read (an open string, unbalanced braces) is returned
 * unchanged.
 */
const prettySparql = (function sparqlFormatter() {
    const CLAUSE = new Set(["SELECT", "CONSTRUCT", "ASK", "DESCRIBE", "WHERE", "FROM", "ORDER", "GROUP", "HAVING", "LIMIT", "OFFSET", "PREFIX", "BASE",
        "OPTIONAL", "FILTER", "BIND", "MINUS", "GRAPH", "SERVICE", "VALUES", "UNION", "INSERT", "DELETE", "WITH", "USING", "LOAD", "CLEAR", "DROP", "CREATE"]);
    const WORDS = new Set([...CLAUSE, "DISTINCT", "REDUCED", "AS", "BY", "ASC", "DESC", "NAMED", "NOT", "IN", "EXISTS", "SILENT", "DATA", "INTO", "TO", "DEFAULT", "ALL",
        "UNDEF", "SEPARATOR", "COUNT", "SUM", "MIN", "MAX", "AVG", "SAMPLE", "GROUP_CONCAT", "STR", "LANG", "LANGMATCHES", "DATATYPE", "BOUND", "IRI", "URI", "BNODE",
        "RAND", "ABS", "CEIL", "FLOOR", "ROUND", "CONCAT", "STRLEN", "UCASE", "LCASE", "ENCODE_FOR_URI", "CONTAINS", "STRSTARTS", "STRENDS", "STRBEFORE", "STRAFTER",
        "YEAR", "MONTH", "DAY", "HOURS", "MINUTES", "SECONDS", "TIMEZONE", "TZ", "NOW", "UUID", "STRUUID", "MD5", "SHA1", "SHA256", "SHA384", "SHA512", "COALESCE", "IF",
        "STRLANG", "STRDT", "SAMETERM", "ISIRI", "ISURI", "ISBLANK", "ISLITERAL", "ISNUMERIC", "REGEX", "SUBSTR", "REPLACE"]);
    // After these a "(" is a group, not the arguments of a function: keep a space before it.
    const SPACED = new Set(["SELECT", "DISTINCT", "REDUCED", "AS", "BY", "IN", "NOT", "HAVING", "VALUES", "FILTER", "WHERE", "CONSTRUCT", "DESCRIBE"]);

    function tokens(src) {
        const out = [];
        let i = 0;
        const n = src.length;
        while (i < n) {
            const c = src[i];
            if (/\s/.test(c)) { i += 1; continue; }
            if (c === "#") { let j = i; while (j < n && src[j] !== "\n") j += 1; out.push({ t: "comment", v: src.slice(i, j).trimEnd() }); i = j; continue; }
            if (c === "<") {
                // An IRI, or a comparison.
                const m = /^<[^<>"{}|^`\\\s]*>/.exec(src.slice(i));
                if (m) { out.push({ t: "word", v: m[0] }); i += m[0].length; continue; }
            }
            if (c === '"' || c === "'") {
                const triple = src.startsWith(c.repeat(3), i);
                const q = triple ? c.repeat(3) : c;
                let j = i + q.length;
                while (j < n && !src.startsWith(q, j)) { if (src[j] === "\\") j += 1; if (!triple && src[j] === "\n") return null; j += 1; }
                if (j >= n) return null;
                j += q.length;
                // Language tag or datatype belongs to the string.
                const tail = /^(@[A-Za-z0-9-]+|\^\^(<[^>\s]*>|[^\s{}();,]+))/.exec(src.slice(j));
                if (tail) j += tail[0].length;
                out.push({ t: "word", v: src.slice(i, j) });
                i = j;
                continue;
            }
            if ("{}();,".includes(c)) { out.push({ t: c, v: c }); i += 1; continue; }
            if (c === "." && (i + 1 >= n || /[\s}#]/.test(src[i + 1]))) { out.push({ t: ".", v: "." }); i += 1; continue; }
            let j = i;
            while (j < n && !/\s/.test(src[j]) && !"{}();,".includes(src[j]) && src[j] !== '"' && src[j] !== "'") {
                if (src[j] === "." && (j + 1 >= n || /[\s}#]/.test(src[j + 1]))) break;
                j += 1;
            }
            if (j === i) j = i + 1;
            out.push({ t: "word", v: src.slice(i, j) });
            i = j;
        }
        return out;
    }

    return function prettySparql(query) {
        const src = String(query || "");
        const toks = tokens(src);
        if (!toks || !toks.length) return src;
        let depthCheck = 0; let parenCheck = 0;
        for (const k of toks) { if (k.t === "{") depthCheck += 1; if (k.t === "}") depthCheck -= 1; if (k.t === "(") parenCheck += 1; if (k.t === ")") parenCheck -= 1; if (depthCheck < 0 || parenCheck < 0) return src; }
        if (depthCheck || parenCheck) return src;

        const lines = [];
        let line = "";
        let depth = 0;
        let paren = 0;
        let hang = false;                  // after ";": the next lines of the same subject sit one step in
        let prev = null;
        let prefixes = false;
        const pad = () => "  ".repeat(depth + (hang ? 1 : 0));
        const flush = () => { if (line.trim()) lines.push(line.replace(/\s+$/, "")); line = ""; };
        const add = (text, glue) => { if (!line) line = pad() + text; else line += (glue === false ? "" : " ") + text; };

        toks.forEach(k => {
            const upper = k.t === "word" ? k.v.toUpperCase() : "";
            const isKeyword = k.t === "word" && WORDS.has(upper) && /^[A-Za-z_]+$/.test(k.v);
            const text = isKeyword ? upper : k.v;
            if (k.t === "comment") { flush(); line = pad() + k.v; flush(); prev = k; return; }
            if (paren > 0) {
                if (k.t === "(") { paren += 1; add("(", !(prev && prev.t === "word" && !SPACED.has(prev.v.toUpperCase())) && prev && prev.t !== "("); prev = k; return; }
                if (k.t === ")") { paren -= 1; add(")", false); prev = k; return; }
                if (k.t === ",") { add(",", false); prev = k; return; }
                add(text, !(prev && prev.t === "("));
                prev = k;
                return;
            }
            if (k.t === "{") { add("{"); flush(); depth += 1; hang = false; prev = k; return; }
            if (k.t === "}") { flush(); depth = Math.max(0, depth - 1); hang = false; line = pad() + "}"; prev = k; return; }
            if (k.t === ".") { add(".", true); flush(); hang = false; prev = k; return; }
            if (k.t === ";") { add(";", true); flush(); hang = true; prev = k; return; }
            if (k.t === ",") { add(",", false); prev = k; return; }
            if (k.t === "(") {
                paren += 1;
                const call = prev && prev.t === "word" && /^[A-Za-z_][\w:-]*$/.test(prev.v) && !SPACED.has(prev.v.toUpperCase());
                add("(", !call);
                prev = k;
                return;
            }
            if (isKeyword && CLAUSE.has(upper)) {
                const sameLine = (upper === "WHERE" && /^\s*(DELETE|INSERT)\b/.test(line)) || (upper === "DATA") || (upper === "UNION" && line.trim() === "}");
                if (!sameLine) {
                    flush();
                    hang = false;
                    // A blank line between the prefixes and the query.
                    if (prefixes && upper !== "PREFIX" && upper !== "BASE") { lines.push(""); prefixes = false; }
                }
                if (upper === "PREFIX" || upper === "BASE") prefixes = true;
            } else if (prev && prev.t === "}" && line.trim() === "}") {
                // Something after a closing brace that is not a clause: its own line.
                flush();
            }
            add(text);
            prev = k;
        });
        flush();
        return lines.join("\n") + "\n";
    };
})();

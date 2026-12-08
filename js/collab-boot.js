/* ==============================================
   JSON-LD Graph Visualization — Live collaboration loader
   ==============================================

   The editor is a static site, and works alone. It edits together with other
   people when it has a collaboration server (server/: a Docker container, a
   Hugging Face Space…), in one of two ways:

     • The page is served by that server, which adds
       <meta name="jsonld-editor-collab"> to it.
     • The page is anywhere else (GitHub Pages, a file server) and someone
       pasted a server's address in 👥 Together, or opened a link with
       ?server=<address>. The address is remembered in this browser.

   Either way collab/client.js (an ES module: Yjs, the shared document,
   presence, history) is loaded and asks for the name and the password. With
   no server, or with ?solo in the URL, nothing is requested and the editor
   works alone as before.

   A server's address in a link is only an address: the code always comes from
   this site (collab/), never from the server. A server this browser has not
   used before is confirmed with the person first.
*/

window.CollabBoot = (function () {
    const SERVER_KEY = "jsonld-editor:collab-server";
    let lastError = null;

    function stored() {
        try { return localStorage.getItem(SERVER_KEY) || null; } catch (_) { return null; }
    }
    function store(value) {
        try { if (value) localStorage.setItem(SERVER_KEY, value); else localStorage.removeItem(SERVER_KEY); } catch (_) { /* private mode */ }
    }

    /** "owner-space.hf.space", a Space page on huggingface.co or any http(s) address → "https://host/path/" (or null). */
    function normalize(input) {
        let text = String(input || "").trim();
        if (!text) return null;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = (/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? "http://" : "https://") + text;
        let u;
        try { u = new URL(text); } catch (_) { return null; }
        if (u.protocol !== "https:" && u.protocol !== "http:") return null;
        // The page of a Space on the Hub → the address the Space itself answers on.
        const space = /^\/spaces\/([^/]+)\/([^/]+)/.exec(u.pathname);
        if (u.hostname === "huggingface.co" && space) {
            const host = `${space[1]}-${space[2]}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
            return `https://${host}.hf.space/`;
        }
        u.search = "";
        u.hash = "";
        if (!u.pathname.endsWith("/")) u.pathname += "/";
        return u.href;
    }

    async function fetchConfig(url, ms) {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
        try {
            const res = await fetch(url, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined });
            if (!res.ok) return null;
            const type = res.headers.get("content-type") || "";
            if (!type.includes("json")) return null;
            const config = await res.json();
            return config && config.collab === true ? config : null;
        } catch (_) {
            return null;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    function hostOf(server) {
        try { return new URL(server).host; } catch (_) { return server; }
    }

    async function detect() {
        lastError = null;
        if (location.protocol === "file:") return null;
        const params = new URLSearchParams(location.search);
        if (params.has("solo")) return null;

        // Served by the collaboration server itself.
        const meta = document.querySelector('meta[name="jsonld-editor-collab"]');
        if (meta) {
            // A busy or waking server can take longer than a moment: ask twice before giving up, and say so.
            const url = new URL(meta.getAttribute("content") || "api/collab/config", document.baseURI);
            const config = await fetchConfig(url, 4000) || await fetchConfig(url, 15000);
            if (!config) lastError = "The collaboration server did not answer, so this page started on its own. Reload to try again.";
            return config;
        }

        // A static page with a server's address: from the link, or remembered.
        const asked = params.get("server");
        const server = normalize(asked) || (asked ? null : stored());
        if (!server) {
            if (asked) lastError = "The link names a collaboration server, but its address is not valid.";
            return null;
        }
        if (location.protocol === "https:" && server.startsWith("http:") && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(server)) {
            lastError = `This page is on https, so the collaboration server must be too (${server}).`;
            return null;
        }
        if (server !== stored() && !window.confirm(`This link connects the editor to a collaboration server at\n\n${hostOf(server)}\n\nYou will work on documents kept on that server, and are asked for its password. Connect?`)) {
            return null;
        }
        // A sleeping Hugging Face Space takes a while to answer.
        const config = await fetchConfig(new URL("api/collab/config", server), 20000);
        if (!config) {
            lastError = `No collaboration server answered at ${hostOf(server)} (asleep, wrong address, or it does not accept this site). 👥 Together lets you try again.`;
            return null;
        }
        store(server);
        return Object.assign({}, config, { server });
    }

    async function start(host, config) {
        const mod = await import(new URL("collab/client.js", document.baseURI).href);
        return mod.startCollab(host, config);
    }

    /** Check an address, remember it and reload the page connected to it. Throws with a message for the person. */
    /** The password typed with the address waits here for the sign-in after the reload, and is read once. */
    const pendingKey = server => `jsonld-editor:collab-pw@${hostOf(server)}`;
    function takePassword(server) {
        try { const k = pendingKey(server); const v = sessionStorage.getItem(k); sessionStorage.removeItem(k); return v || null; } catch (_) { return null; }
    }

    async function connect(input, password) {
        const server = normalize(input);
        if (!server) throw new Error("That is not an address. Example: https://you-jsonld-editor.hf.space");
        if (location.protocol === "file:") throw new Error("Open the editor from a web address (not a file on disk) to edit together.");
        if (location.protocol === "https:" && server.startsWith("http:") && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(server)) throw new Error("This page is on https, so the server address must start with https:// too.");
        const config = await fetchConfig(new URL("api/collab/config", server), 20000);
        if (!config) throw new Error(`No collaboration server answered at ${hostOf(server)}. Check the address; a sleeping Hugging Face Space needs a minute to wake up.`);
        if (config.auth && password) {
            // Say now if the password is wrong, not after the page has reloaded.
            let res = null;
            try {
                res = await fetch(new URL("api/login", server), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "check", password }), cache: "no-store" });
            } catch (_) { /* the sign-in after the reload reports it */ }
            if (res && res.status === 401) throw new Error("Wrong password for this server.");
            if (res && res.status === 429) throw new Error("Too many attempts. Wait a few minutes and try again.");
            try { sessionStorage.setItem(pendingKey(server), password); } catch (_) { /* asked again at sign-in */ }
        }
        store(server);
        const u = new URL(location.href);
        u.search = "";
        u.searchParams.set("server", server);
        location.href = u.href;
    }

    /** Forget the server and go back to editing alone. */
    function disconnect() {
        store(null);
        const u = new URL(location.href);
        u.search = "";
        location.href = u.href;
    }

    // ── 👥 Together: paste a server's address (static page only) ──

    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function openDialog() {
        const overlay = el("div", "modal-overlay collab-overlay");
        const form = el("form", "modal collab-modal collab-connect");
        overlay.appendChild(form);
        form.appendChild(el("h2", "", "Edit together"));
        form.appendChild(el("p", "modal-subtitle", "Paste the address of a collaboration server and its password. You choose your name next; the documents are kept on that server."));
        const label = el("label", "wb-field");
        label.appendChild(el("span", "", "Server address"));
        const input = el("input", "wb-input");
        input.type = "text";
        input.inputMode = "url";
        input.autocomplete = "url";
        input.spellcheck = false;
        input.placeholder = "https://you-jsonld-editor.hf.space";
        input.value = stored() || "";
        label.appendChild(input);
        form.appendChild(label);
        const pwLabel = el("label", "wb-field");
        pwLabel.appendChild(el("span", "", "Password"));
        const pw = el("input", "wb-input");
        pw.type = "password";
        pw.autocomplete = "current-password";
        pw.placeholder = "The server's password";
        pwLabel.appendChild(pw);
        form.appendChild(pwLabel);
        const err = el("div", "collab-error", lastError || "");
        form.appendChild(err);
        const actions = el("div", "wb-actions");
        const go = el("button", "wb-btn primary", "Connect");
        go.type = "submit";
        const cancel = el("button", "wb-btn", "Cancel");
        cancel.type = "button";
        actions.appendChild(go);
        actions.appendChild(cancel);
        form.appendChild(actions);
        const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey, true); };
        const onKey = e => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
        document.addEventListener("keydown", onKey, true);
        cancel.addEventListener("click", close);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        form.addEventListener("submit", async e => {
            e.preventDefault();
            err.textContent = "";
            go.disabled = true;
            go.textContent = "Connecting…";
            try { await connect(input.value, pw.value); } catch (er) { err.textContent = er.message; go.disabled = false; go.textContent = "Connect"; }
        });
        document.body.appendChild(overlay);
        setTimeout(() => input.focus(), 30);
    }

    document.addEventListener("DOMContentLoaded", () => {
        const btn = document.getElementById("collab-connect-btn");
        if (!btn) return;
        // Served by a collaboration server: the session bar replaces this button.
        if (document.querySelector('meta[name="jsonld-editor-collab"]') || location.protocol === "file:") { btn.hidden = true; return; }
        btn.addEventListener("click", openDialog);
    });

    return { takePassword, detect, start, connect, disconnect, normalize, openDialog, error: () => lastError, server: stored };
})();

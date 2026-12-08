/* ==============================================
   Live collaboration — browser side
   ==============================================

   Loaded by js/collab-boot.js only when the page has a collaboration server
   (server/): the one that serves it, or the one whose address was pasted into
   a static copy of the editor (config.server). It signs the person in, opens a shared
   document over WebSocket (Yjs + y-websocket) and keeps it in step with the
   editor:

     local edit   app.applyText → afterLocalApply → three-way merge into the
                  shared state (model.commitLocal) with a log entry saying who
                  did what; if the others changed something meanwhile, the
                  merged document is shown.
     remote edit  the shared state changes → pull → host.applyRemote. While the
                  person is typing (unapplied text), their text is left alone:
                  the graph shows the others' changes and the text merges as
                  soon as it is applied.
     undo         Ctrl+Z (editor, or anywhere outside a text field) undoes your
                  own last change only (Y.UndoManager); the log says so.
     presence     each person's selection, the node they edit and their view
                  (Yjs awareness): rings on the graph and the diagram, marks in
                  the source, avatars in the bar.
     canvas       js/canvas.js gets an adapter (canvasAdapter): where the nodes
                  are and the drawings are shared (Yjs types "canvas-pos" and
                  "canvas-ink": not part of the document, its log or undo),
                  everyone's mouse and "cast my view" go through awareness.
                  The saved views are the room's too (Yjs map "canvas-views",
                  one entry for each name in small letters), and what a
                  person's AI agent does is in their presence (`agent`), so
                  everyone sees it.
*/

import { Y, WebsocketProvider } from "./vendor/collab-deps.mjs";
import { createModel, decompose, compose, sameJson, labelOfEntry, displayIdOfKey, ROOT } from "./model.js";
import { createCollabUI } from "./ui.js";

const M = createModel(Y);
const MSG_NOTICE = 100;            // server → browser: a JSON notice (an invitation to another room)
const UID_KEY = "jsonld-editor:collab-uid";
const LOCAL = { local: true };      // my edits: tracked by undo
const LOCAL_META = { meta: true };  // my log entries for undo/redo: not undoable
const FLASH_MS = 4000;
const CANVAS = { canvas: true };    // my changes to the shared canvas (node places, drawings)

function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (_) { return null; }
}
function writeJson(key, value) {
    try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* storage blocked */ }
}

function browserId() {
    let id = null;
    try { id = localStorage.getItem(UID_KEY); } catch (_) { /* blocked */ }
    if (!id || !/^[a-z0-9]{6,32}$/.test(id)) {
        id = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
        try { localStorage.setItem(UID_KEY, id); } catch (_) { /* blocked */ }
    }
    return id;
}

function indentOf(text) {
    const m = /\n( +)"/.exec(text || "");
    return m ? Math.min(8, m[1].length) : 2;
}

export async function startCollab(host, config) {
    const listeners = new Map();
    const emit = (ev, ...args) => (listeners.get(ev) || []).forEach(fn => { try { fn(...args); } catch (err) { console.error(err); } });
    // The server: this page's own, or the address pasted into a static page.
    // A session belongs to one server: its token is never sent to another.
    const BASE = config.server || document.baseURI;
    const suffix = config.server ? `@${new URL(config.server).host}` : "";
    const SESSION_KEY = `jsonld-editor:collab-session${suffix}`;
    const LAST_DOC_KEY = `jsonld-editor:collab-last-doc${suffix}`;
    const startParams = new URLSearchParams(location.search);
    let inviteToken = startParams.get("invite");   // a guest link: no password, one room
    // The password typed with the server's address (👥 Together): only the name is asked.
    let givenPassword = config.server && window.CollabBoot && window.CollabBoot.takePassword ? window.CollabBoot.takePassword(config.server) : null;
    let session = readJson(SESSION_KEY);
    // A guest of one room who opens a guest link signs in with that link.
    if (inviteToken && session && session.user && session.user.scope) session = null;
    let current = null;          // the open shared document
    let status = "offline";
    const flashes = [];          // { iri, color, name, until }

    // ── Can only look ──
    // The role is in the signed session (a read-only guest link). The server enforces it:
    // it drops every document update of such a connection and refuses the API routes that
    // change something. Here the edit is stopped before it is made, so this person's copy
    // never differs from the room's.
    const readOnly = () => Boolean(session && session.user && session.user.role === "read");
    const READ_ONLY_TEXT = "You can look, not edit: your guest link is read-only. Nothing in this room can be changed from here (the document, drawings and notes, where the nodes are, saved views).";
    let refusedAt = 0;
    /** Say (once in a while) that this person cannot edit, and put their text back as the room has it. Returns false. */
    function refuseEdit(quiet) {
        const now = Date.now();
        if (!quiet && now - refusedAt > 5000) { refusedAt = now; host.notify(READ_ONLY_TEXT, "warning"); }
        if (current && current.ready && host.isEditorDirty()) discardLocalEdit();
        return false;
    }
    /** The source editor takes no typing from someone who can only look (the cursor and the selection still work). */
    function lockSource() {
        const area = document.getElementById("jsonld-editor-textarea");
        const cm = area && area.nextElementSibling && area.nextElementSibling.CodeMirror;
        const on = readOnly() && Boolean(current);
        if (cm && Boolean(cm.getOption("readOnly")) !== on) cm.setOption("readOnly", on);
        document.body.classList.toggle("collab-read-only", on);
    }
    /** The shared canvas for someone who can only look: it reads, and its changes are refused. */
    function lookOnly(adapter) {
        if (!readOnly()) return adapter;
        ["addStroke", "addStrokes", "restoreStrokes", "removeStrokes", "setView", "deleteView"].forEach(k => { if (typeof adapter[k] === "function") adapter[k] = () => { refuseEdit(); }; });
        // A layout on this screen moves the nodes here only: not an attempt to edit.
        adapter.setPos = () => {};
        adapter.readOnly = true;
        return adapter;
    }

    // ── Server API ──

    async function api(method, path, body) {
        const res = await fetch(new URL(`api/${path}`, BASE), {
            method,
            headers: Object.assign({ "Content-Type": "application/json" }, session ? { Authorization: `Bearer ${session.token}` } : {}),
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: "no-store",
        });
        let data = null;
        try { data = await res.json(); } catch (_) { /* not JSON */ }
        if (res.status === 401 && path !== "login") {
            session = null;
            writeJson(SESSION_KEY, null);
            emit("signed-out");
        }
        if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
        return data;
    }

    async function signIn(form, invite) {
        const r = await api("POST", "login", Object.assign({ name: form.name, color: form.color, id: browserId() }, invite ? { invite } : { password: form.password }));
        session = { token: r.token, user: r.user };
        writeJson(SESSION_KEY, session);
        return session.user;
    }

    /** What an invitation says about its role, to word the sign-in form (the server checks the signature; this is only read). */
    function inviteRole(token) {
        try {
            const body = String(token).split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
            const p = JSON.parse(atob(body));
            return p && p.role !== undefined && p.role !== null && p.role !== "edit" ? "read" : "edit";
        } catch (_) { return "edit"; }
    }

    async function ensureSession(ui) {
        if (session && session.user && session.user.exp > Date.now() + 60000) {
            try {
                // What the server reads in the signed token is the truth about the role, not what this browser kept.
                const me = await api("GET", "me");
                if (me && me.user && me.user.role === "read") session.user.role = "read"; else delete session.user.role;
                return;
            } catch (err) { if (err.status !== 401) throw err; }
        }
        let error = null;
        for (;;) {
            const invited = Boolean(inviteToken && config.auth);
            const known = Boolean(givenPassword) && config.auth && !invited;
            const form = await ui.showLogin({ title: config.title, auth: config.auth && !invited && !known, invited, invitedToLook: invited && inviteRole(inviteToken) === "read", server: config.server ? new URL(config.server).host : null, error, last: (readJson(SESSION_KEY) || {}).user || session && session.user });
            if (form === "__leave") { window.CollabBoot.disconnect(); return new Promise(() => {}); }
            try {
                await signIn(known ? Object.assign({}, form, { password: givenPassword }) : form, invited ? inviteToken : null);
                givenPassword = null;
                return;
            } catch (err) {
                if (known && err.status === 401) givenPassword = null; // wrong after all: ask for it
                error = err.message;
                if (invited && err.status === 401) inviteToken = null; // expired: the password still works
            }
        }
    }

    // ── Shared document ──

    function serialize(json) {
        return JSON.stringify(json === null || json === undefined ? {} : json, null, indentOf(host.getText())) + "\n";
    }

    function touchesDoc(tr) {
        const p = M.parts(tr.doc);
        return [p.meta, p.ctx, p.entries, p.order].some(t => tr.changedParentTypes.has(t) || tr.changed.has(t));
    }

    function wsUrl() {
        const u = new URL("ws", BASE);
        u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
        return u.href.replace(/\/$/, "");
    }

    function closeDoc() {
        if (!current) return;
        const c = current;
        current = null;
        clearTimeout(c.pullTimer);
        if (host.getCanvas()) host.getCanvas().setShared(null);
        lockSource();
        try { c.provider.destroy(); } catch (_) { /* ignore */ }
        try { c.undo.destroy(); } catch (_) { /* ignore */ }
        c.ydoc.destroy();
    }

    function openDoc(id, ui) {
        closeDoc();
        const ydoc = new Y.Doc();
        if (readOnly()) {
            // Can only look: nothing of mine goes into my copy of the shared state (the server would
            // drop it and my copy would differ from the room's). Every change this page makes — the
            // document, the log, the canvas — is a call of this method; what the others do arrives
            // as before: the provider applies it without it.
            ydoc.transact = () => undefined;
        }
        const provider = new WebsocketProvider(wsUrl(), id, ydoc, { params: { token: session.token }, maxBackoffTime: 8000 });
        const undo = new Y.UndoManager(M.undoScope(ydoc), { trackedOrigins: new Set([LOCAL]), captureTimeout: 1000 });
        const c = {
            id, ydoc, provider, undo,
            base: null,
            ready: false,
            title: id,
            pullTimer: null,
            pendingRemote: false,
            lastWhat: "",
            closedReason: null,
        };
        current = c;

        // Label each undo step; the step an undo/redo creates keeps the label it reverses.
        undo.on("stack-item-added", ev => { ev.stackItem.meta.set("what", c.carryWhat || c.lastWhat || "an edit"); });

        provider.on("status", ev => {
            if (current !== c) return;
            status = ev.status === "connected" ? (c.ready ? "connected" : "syncing") : ev.status === "connecting" ? "connecting" : "offline";
            emit("status", status);
        });
        provider.on("sync", synced => {
            if (current !== c || !synced) return;
            status = "connected";
            emit("status", status);
        });

        ydoc.on("afterTransaction", tr => {
            if (current !== c || !c.ready) return;
            if (tr.origin === LOCAL || tr.origin === LOCAL_META) return;
            if (touchesDoc(tr)) schedulePull(tr.origin === undo ? "undo" : "remote");
            const p = M.parts(ydoc);
            if (tr.changed.has(p.info) || tr.changedParentTypes.has(p.info)) {
                c.title = p.info.get("title") || c.id;
                host.setDocName(c.title);
                emit("doc", c);
            }
        });
        M.parts(ydoc).log.observe(ev => {
            if (current !== c || !c.ready) return;
            const origin = ev.transaction.origin;
            const added = [];
            ev.changes.added.forEach(item => item.content.getContent().forEach(e => { if (e && typeof e === "object") added.push(e); }));
            if (origin !== LOCAL && origin !== LOCAL_META) added.forEach(e => { if (!e.user || e.user.id !== session.user.id) remoteEntry(e); });
            emit("log");
        });
        M.parts(ydoc).prov.observe(() => { if (current === c && c.ready) emit("prov"); });

        // Notices from the server (not part of Yjs): someone invites me to another room.
        provider.messageHandlers[MSG_NOTICE] = (_enc, decoder) => {
            try {
                let len = 0;
                let shift = 0;
                let b;
                do { b = decoder.arr[decoder.pos++]; len += (b & 127) * 2 ** shift; shift += 7; } while (b > 127);
                const notice = JSON.parse(new TextDecoder().decode(decoder.arr.subarray(decoder.pos, decoder.pos + len)));
                decoder.pos += len;
                if (current === c && notice && notice.type === "invite" && notice.doc && notice.doc.id !== c.id) emit("invited", notice);
            } catch (err) { console.warn("collab notice:", err.message); }
        };

        provider.awareness.setLocalState({
            user: Object.assign({ id: session.user.id, name: session.user.name, color: session.user.color }, readOnly() ? { role: "read" } : {}),
            sel: [],
            view: host.state.view,
            at: Date.now(),
        });
        // A mouse moves many times a second: only a change of who is here, what they
        // select or where they edit redraws the marks, the bar and the lists.
        let presenceKey = "";
        let lastCaretKey = "";
        const focusOf = new Map();
        const seenCasts = new Set();
        let agentKey = "";
        provider.awareness.on("change", () => {
            if (current !== c) return;
            const canvas = host.getCanvas();
            const parts = [];
            let agents = "";
            provider.awareness.getStates().forEach((st, clientId) => {
                if (!st || !st.user) return;
                parts.push([clientId, st.user, st.sel, st.focus, st.editing, st.view, st.typing]);
                if (clientId === c.ydoc.clientID) return;
                // Someone's AI agent did something: its number changed (js/canvas-agent.js).
                if (st.agent) agents += `${clientId}:${typeof st.agent.n === "number" ? st.agent.n : "?"};`;
                // Someone selected a node: a ring pulses around it.
                if (st.focus && focusOf.get(clientId) !== st.focus && c.ready && canvas) canvas.sharedChanged("select", { id: st.focus, color: st.user.color });
                focusOf.set(clientId, st.focus || null);
                // Someone cast their view (once each; not the ones from before I arrived).
                if (st.cast && st.cast.id && !seenCasts.has(st.cast.id)) {
                    seenCasts.add(st.cast.id);
                    if (c.ready && Date.now() - c.readyAt > 1500 && canvas) canvas.sharedChanged("cast", { v: st.cast.v, cam: st.cast.cam, user: { name: st.user.name, color: st.user.color } });
                }
            });
            if (canvas) canvas.sharedChanged("cursors");
            if (agents !== agentKey && c.ready && canvas) { agentKey = agents; canvas.sharedChanged("agent"); }
            // A cursor that moved inside the same node only redraws the cursors in the text.
            const carets = [];
            provider.awareness.getStates().forEach((st, clientId) => { if (st && st.caret && clientId !== c.ydoc.clientID) carets.push([clientId, st.caret.dl, st.caret.ch, st.fmt]); });
            const caretKey = JSON.stringify(carets);
            const key = JSON.stringify(parts);
            if (key === presenceKey) { if (caretKey !== lastCaretKey) { lastCaretKey = caretKey; if (c.ready) editorPresence(); } return; }
            lastCaretKey = caretKey;
            presenceKey = key;
            applyMarks();
            emit("presence");
        });
        // The shared canvas: places of the nodes, drawings.
        ydoc.getArray("canvas-ink").observe(() => { if (current === c && c.ready && host.getCanvas()) host.getCanvas().sharedChanged("ink"); });
        ydoc.getMap("canvas-pos").observe(ev => { if (current === c && c.ready && ev.transaction.origin !== CANVAS && host.getCanvas()) host.getCanvas().sharedChanged("pos"); });
        // The saved views of the room: the list in everyone's layout menu.
        ydoc.getMap("canvas-views").observe(() => { if (current === c && c.ready && host.getCanvas()) host.getCanvas().sharedChanged("views"); });

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => { if (!c.ready) emit("status", "slow"); }, 6000);
            provider.on("closed", ev => {
                if (current !== c) return;
                c.closedReason = ev;
                clearTimeout(timeout);
                status = "offline";
                emit("status", status);
                if (!c.ready) reject(Object.assign(new Error(ev.reason || "closed"), { code: ev.code }));
                else emit("closed", ev);
            });
            provider.once("sync", () => {
                if (current !== c) return;
                clearTimeout(timeout);
                c.ready = true;
                c.readyAt = Date.now();
                // Before the first render: the nodes go where the others have them.
                if (host.getCanvas()) host.getCanvas().setShared(lookOnly(canvasAdapter(c)));
                const p = M.parts(ydoc);
                c.title = p.info.get("title") || id;
                c.base = M.project(ydoc);
                host.loadShared(serialize(compose(c.base) || {}), c.title);
                writeJson(LAST_DOC_KEY, id);
                const url = new URL(location.href);
                url.searchParams.set("doc", id);
                url.searchParams.delete("invite");
                if (config.server) url.searchParams.set("server", config.server);
                history.replaceState(null, "", url);
                status = "connected";
                lockSource();
                emit("status", status);
                emit("doc", c);
                emit("log");
                resolve(c);
            });
        });
    }

    // ── Local → shared ──

    function afterLocalApply(doc, info) {
        const c = current;
        if (!c || !c.ready) return;
        if (readOnly()) { refuseEdit(); return; } // never reached through app.applyText, which asks canEdit() first
        const next = decompose(doc, c.base);
        if (sameJson(compose(next), compose(c.base))) return;
        c.lastWhat = info.reason || (info.tool ? `🤖 ${info.tool}` : "an edit");
        // One undo step per action; typing in the source groups (≈1 s bursts).
        if (info.via !== "source" || c.lastVia !== "source") c.undo.stopCapturing();
        c.lastVia = info.via;
        const { entry } = M.commitLocal(c.ydoc, c.base, next, {
            user: session.user,
            via: info.via,
            what: info.reason,
            tool: info.tool,
            origin: LOCAL,
        });
        c.base = M.project(c.ydoc);
        c.pendingRemote = false;
        const merged = compose(c.base);
        if (!sameJson(merged, doc)) host.applyRemote(serialize(merged), {});
        emit("pending", false);
        if (entry) emit("log");
        updateTyping();
    }

    // ── Shared → local ──

    function schedulePull(kind) {
        const c = current;
        if (!c) return;
        clearTimeout(c.pullTimer);
        c.pullTimer = setTimeout(() => pull(c), kind === "remote" ? 40 : 0);
    }

    function isEmpty(change) {
        return !change.nodes.length && !change.context.length && !change.root.length && !change.structure;
    }

    function pull(c) {
        if (current !== c || !c.ready) return;
        const next = M.project(c.ydoc);
        if (isEmpty(M.compare(c.base, next))) {
            if (!host.isEditorDirty()) c.base = next;
            return;
        }
        if (host.isEditorDirty()) {
            host.applyRemote(serialize(compose(next)), { keepEditor: true });
            c.pendingRemote = true;
            emit("pending", true);
        } else {
            c.base = next;
            host.applyRemote(serialize(compose(next)), {});
            c.pendingRemote = false;
            emit("pending", false);
        }
    }

    /** Throw away unapplied typing and show the shared document. */
    function discardLocalEdit() {
        const c = current;
        if (!c) return;
        c.base = M.project(c.ydoc);
        host.applyRemote(serialize(compose(c.base)), {});
        c.pendingRemote = false;
        emit("pending", false);
    }

    host.editor.onTextChange(() => {
        const c = current;
        if (!c || !c.ready) return;
        if (c.pendingRemote && !host.isEditorDirty()) schedulePull("remote");
        if (readOnly()) {
            // Text that got in some other way than typing (the editor itself is locked): put it back.
            lockSource();
            clearTimeout(c.refuseTimer);
            c.refuseTimer = setTimeout(() => { if (current === c && host.isEditorDirty()) refuseEdit(); }, 250);
            return;
        }
        updateTyping();
    });

    // ── Undo / redo: only my own changes ──

    function undoRedo(kind) {
        const c = current;
        if (!c || !c.ready) return false;
        if (host.isEditorDirty()) return false; // let the editor undo the typing first
        const um = c.undo;
        const stack = kind === "undo" ? um.undoStack : um.redoStack;
        if (!stack.length) {
            host.notify(kind === "undo" ? "Nothing of yours to undo in this document." : "Nothing to redo.", "info");
            return true;
        }
        const item = stack[stack.length - 1];
        const what = item.meta.get("what") || "an edit";
        const label = `${kind === "undo" ? "Undid" : "Redid"}: ${what}`;
        const before = M.project(c.ydoc);
        c.carryWhat = what;
        try {
            if (kind === "undo") um.undo(); else um.redo();
        } finally {
            c.carryWhat = null;
        }
        um.stopCapturing();
        c.lastVia = kind;
        // The log entry goes right after the change, so the server files them together.
        const change = M.compare(before, M.project(c.ydoc));
        if (!isEmpty(change)) {
            M.recordOnly(c.ydoc, change, { user: session.user, via: kind, what: label, origin: LOCAL_META });
            emit("log");
        }
        host.notify(`${label} (only your own changes are undone).`, "info");
        return true;
    }
    host.editor.setUndoHandler(undoRedo);
    document.addEventListener("keydown", e => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k !== "z" && k !== "y") return;
        const t = e.target;
        if (t && (t.closest && t.closest(".CodeMirror, input, textarea, select, [contenteditable='true']"))) return;
        const kind = k === "y" || (k === "z" && e.shiftKey) ? "redo" : "undo";
        if (undoRedo(kind)) e.preventDefault();
    });

    // ── Presence ──

    function localState() {
        return current && current.provider.awareness.getLocalState();
    }

    function setPresence(patch) {
        const c = current;
        if (!c) return;
        const s = Object.assign({}, localState() || {}, patch, { at: Date.now() });
        c.provider.awareness.setLocalState(s);
    }

    /** What js/canvas.js needs from the shared session. */
    function canvasAdapter(c) {
        const ink = c.ydoc.getArray("canvas-ink");
        const pos = c.ydoc.getMap("canvas-pos");
        const views = c.ydoc.getMap("canvas-views");
        const viewKey = name => String(name || "").trim().toLowerCase();
        const key = (view, id) => `${view}\n${id}`;
        const live = fn => (...args) => (current === c ? fn(...args) : undefined);
        return {
            user: () => session.user,
            people: () => {
                const seen = new Map();
                others().forEach(o => { if (!o.self && o.user.id !== session.user.id && !seen.has(o.user.id)) seen.set(o.user.id, { name: o.user.name, color: o.user.color }); });
                return [...seen.values()];
            },
            strokes: () => ink.toArray().filter(s => s && typeof s === "object" && (Array.isArray(s.pts) || (s.t === "text" && typeof s.text === "string") || (s.t === "region" && Array.isArray(s.ids)) || (s.t === "media" && typeof s.src === "string"))),
            addStroke: live(s => c.ydoc.transact(() => ink.push([Object.assign({}, s, { by: session.user.name })]), CANVAS)),
            // Several at once (a workspace file was imported): one change for the others.
            addStrokes: live(list => c.ydoc.transact(() => ink.push(list.map(s => Object.assign({}, s, { by: session.user.name }))), CANVAS)),
            // Undo on the canvas (js/canvas-undo.js) puts items back as they were: [{ s: the item, with who made it, prev: the id
            // of the item that was before it, or null }]. Each goes after that item, or at the end when it is gone; never twice.
            restoreStrokes: live(list => c.ydoc.transact(() => {
                list.forEach(e => {
                    const all = ink.toArray();
                    if (!e || !e.s || all.some(s => s && s.id === e.s.id)) return;
                    let at = e.prev === null ? 0 : all.length;
                    if (e.prev !== null) for (let i = all.length - 1; i >= 0; i--) if (all[i] && all[i].id === e.prev) { at = i + 1; break; }
                    ink.insert(at, [Object.assign({}, e.s, { by: e.s.by || session.user.name })]);
                });
            }, CANVAS)),
            // The saved views of the room, as they are stored: js/canvas-views.js checks each before it is used.
            // One entry for each name, whatever its capitals: saving a name again replaces it for everyone.
            views: () => { const out = []; views.forEach(v => { if (v && typeof v === "object") out.push(v); }); return out; },
            setView: live(entry => c.ydoc.transact(() => views.set(viewKey(entry.name), Object.assign({}, entry, { by: session.user.name })), CANVAS)),
            deleteView: live(name => c.ydoc.transact(() => {
                const gone = [];
                views.forEach((v, k) => { if (k === viewKey(name) || (v && viewKey(v.name) === viewKey(name))) gone.push(k); });
                gone.forEach(k => views.delete(k));
            }, CANVAS)),
            // What my AI agent does, for the others to see (a small object, or null; `n` changes with every update).
            setAgent: live(agent => { const s = localState(); if (s && (agent || s.agent)) setPresence({ agent: agent || null }); }),
            agents: () => {
                const out = [];
                if (current !== c) return out;
                c.provider.awareness.getStates().forEach((st, clientId) => {
                    if (!st || !st.user || !st.agent || clientId === c.ydoc.clientID) return;
                    out.push({ key: clientId, name: st.user.name, agent: st.agent });
                });
                return out;
            },
            removeStrokes: live(ids => c.ydoc.transact(() => {
                for (let i = ink.length - 1; i >= 0; i--) { const s = ink.get(i); if (s && ids.includes(s.id)) ink.delete(i, 1); }
            }, CANVAS)),
            pos: (view, id) => { const p = pos.get(key(view, id)); return Array.isArray(p) && p.length === 2 ? p : null; },
            setPos: live((view, map) => c.ydoc.transact(() => {
                map.forEach((p, id) => {
                    const old = pos.get(key(view, id));
                    if (!old || Math.abs(old[0] - p[0]) > 0.05 || Math.abs(old[1] - p[1]) > 0.05) pos.set(key(view, id), p);
                });
            }, CANVAS)),
            setCursor: live(cur => { const s = localState(); if (s && (cur || s.cur)) setPresence({ cur: cur || null }); }),
            cursors: () => {
                const out = [];
                if (current !== c) return out;
                c.provider.awareness.getStates().forEach((st, clientId) => {
                    if (!st || !st.user || !st.cur || clientId === c.ydoc.clientID) return;
                    out.push({ key: clientId, user: st.user, x: st.cur.x, y: st.cur.y, v: st.cur.v });
                });
                return out;
            },
            cast: live(data => {
                const id = Math.random().toString(36).slice(2, 10);
                setPresence({ cast: { id, v: data.v, cam: data.cam } });
                setTimeout(() => { const s = localState(); if (current === c && s && s.cast && s.cast.id === id) setPresence({ cast: null }); }, 4000);
            }),
        };
    }

    function updateTyping() {
        const typing = host.isEditorDirty();
        const s = localState();
        if (s && Boolean(s.typing) !== typing) setPresence({ typing });
    }

    host.ui.onSelectionChange((id, ids) => {
        setPresence({ sel: (ids && ids.length ? ids : id ? [id] : []).slice(0, 40), focus: id || null });
    });
    let cursorTimer = null;
    host.editor.onCursorActivity(() => {
        clearTimeout(cursorTimer);
        cursorTimer = setTimeout(() => {
            if (!host.editor.isJsonldEditorOpen()) { setPresence({ editing: null }); return; }
            // The node, and where in its block: the others draw my cursor in their text.
            const c = host.editor.cursorInNode();
            setPresence({ editing: c ? host.rawToIri(c.raw) : null, caret: c ? { dl: c.dl, ch: c.ch } : null, fmt: c ? c.fmt : null });
        }, 120);
    });

    function others() {
        const c = current;
        if (!c) return [];
        const out = [];
        c.provider.awareness.getStates().forEach((st, clientId) => {
            if (!st || !st.user) return;
            out.push({ clientId, self: clientId === c.ydoc.clientID, user: st.user, sel: st.sel || [], focus: st.focus || null, editing: st.editing || null, view: st.view, typing: Boolean(st.typing), at: st.at });
        });
        return out;
    }

    /** Rings on the graph and the diagram, marks in the source. */
    function applyMarks() {
        const marks = new Map();
        const push = (iri, m) => { if (!iri) return; if (!marks.has(iri)) marks.set(iri, []); marks.get(iri).push(m); };
        const now = Date.now();
        others().forEach(o => {
            if (o.self) return;
            o.sel.forEach(iri => push(iri, { name: o.user.name, color: o.user.color }));
        });
        for (let i = flashes.length - 1; i >= 0; i -= 1) if (flashes[i].until < now) flashes.splice(i, 1);
        flashes.forEach(f => push(f.iri, { name: f.name, color: f.color, flash: true }));
        const g = host.graph;
        g.forEachNode((id, a) => {
            const m = marks.get(id);
            if (m) {
                g.setNodeAttribute(id, "collabMarks", m);
                g.setNodeAttribute(id, "forceLabel", true);
            } else if (a.collabMarks) {
                g.removeNodeAttribute(id, "collabMarks");
                g.setNodeAttribute(id, "forceLabel", false);
            }
        });
        host.sigma.refresh();
        const d = host.getDiagram();
        if (d && d.setMarks) d.setMarks(marks);
        editorPresence();
    }

    /** The others in my text: the node each one is on, and the cursor of those who are writing. */
    function editorPresence() {
        const c = current;
        if (!c) return;
        const list = [];
        c.provider.awareness.getStates().forEach((st, clientId) => {
            if (!st || !st.user || clientId === c.ydoc.clientID || !(st.editing || st.focus)) return;
            list.push({ nodeId: st.editing || st.focus, name: st.user.name, color: st.user.color, typing: Boolean(st.typing) && Boolean(st.editing), at: st.editing && st.caret ? st.caret : null, fmt: st.fmt || null });
        });
        host.editor.setPresence(list);
    }

    function remoteEntry(e) {
        const iris = (e.nodes || []).filter(n => n.op !== "-").map(n => host.rawToIri(displayIdOfKey(n.key) || n.id)).filter(Boolean);
        const until = Date.now() + FLASH_MS;
        iris.slice(0, 30).forEach(iri => flashes.push({ iri, color: (e.user && e.user.color) || "#64748b", name: e.user ? e.user.name : "", until }));
        setTimeout(applyMarks, 80);
        setTimeout(applyMarks, FLASH_MS + 50);
        emit("remote-entry", e);
    }

    // ── Queries for the UI ──

    function logEntries() {
        if (!current) return [];
        return M.parts(current.ydoc).log.toArray().slice().reverse();
    }

    /** The shared key of a graph node (its @id as written), or null. */
    function keyForIri(iri) {
        const c = current;
        if (!c || !c.base) return null;
        const model = host.state.model;
        const node = model && model.nodes.get(iri);
        const forms = new Set([iri].concat(node && node.rawForms ? [...node.rawForms] : []));
        const entry = c.base.entries.find(e => forms.has(displayIdOfKey(e.key)));
        if (entry) return entry.key;
        if (c.base.root && typeof c.base.root["@id"] === "string" && forms.has(c.base.root["@id"])) return ROOT;
        return null;
    }

    function provenance(key) {
        if (!current || !key) return null;
        return M.parts(current.ydoc).prov.get(key) || null;
    }

    /** Set nodes (and prefixes) back to how they were before a log entry. */
    function revertEntry(entry) {
        const c = current;
        if (!c) return false;
        if (readOnly()) return refuseEdit();
        if (host.isEditorDirty()) { host.notify("Apply or discard your edit in the source first.", "warning"); return false; }
        if ((entry.nodes || []).some(n => (n.before && n.before.truncated) || (n.after && n.after.truncated))) {
            host.notify("This change is too large to revert from the log; restore a version instead.", "warning");
            return false;
        }
        const d = JSON.parse(JSON.stringify(c.base));
        (entry.nodes || []).forEach(n => {
            const i = d.entries.findIndex(e => e.key === n.key);
            if (n.key === ROOT) { if (n.before) d.root = n.before; return; }
            if (n.op === "+") { if (i >= 0) d.entries.splice(i, 1); }
            else if (n.before) {
                if (i >= 0) d.entries[i].obj = n.before;
                else d.entries.push({ key: n.key, obj: n.before });
            }
        });
        const ctx = new Map(d.ctx);
        (entry.context || []).forEach(x => {
            if (x.op === "+") ctx.delete(x.key);
            else if (x.before !== undefined) ctx.set(x.key, x.before);
        });
        d.ctx = [...ctx.entries()];
        const who = entry.user && entry.user.id === session.user.id ? "my" : `${entry.user ? entry.user.name : "someone"}'s`;
        return host.applyLocal(serialize(compose(d)), { via: "revert", reason: `Reverted ${who} change “${entry.what || summarize(entry)}”` });
    }

    function summarize(entry) {
        const n = entry.nodes || [];
        const add = n.filter(x => x.op === "+").length;
        const ch = n.filter(x => x.op === "~").length;
        const del = n.filter(x => x.op === "-").length;
        const parts = [];
        if (add) parts.push(`added ${add === 1 ? n.find(x => x.op === "+").id : `${add} nodes`}`);
        if (ch) parts.push(`changed ${ch === 1 ? n.find(x => x.op === "~").id : `${ch} nodes`}`);
        if (del) parts.push(`removed ${del === 1 ? n.find(x => x.op === "-").id : `${del} nodes`}`);
        if ((entry.context || []).length) parts.push(`@context: ${entry.context.map(x => `${x.op === "-" ? "−" : x.op === "+" ? "+" : "~"}${x.key}`).join(" ")}`);
        return parts.join(", ") || "changed the document";
    }

    async function restoreVersion(v) {
        const c = current;
        if (!c) return false;
        if (readOnly()) return refuseEdit();
        if (host.isEditorDirty()) { host.notify("Apply or discard your edit in the source first.", "warning"); return false; }
        const full = v.doc ? v : (await api("GET", `docs/${c.id}/versions/${encodeURIComponent(v.id)}`)).version;
        return host.applyLocal(serialize(full.doc), { via: "restore", reason: `Restored version “${full.label}” (${new Date(full.at).toLocaleString()})` });
    }

    async function compareVersion(v) {
        const c = current;
        const full = v.doc ? v : (await api("GET", `docs/${c.id}/versions/${encodeURIComponent(v.id)}`)).version;
        const old = decompose(full.doc, c.base);
        return { version: full, change: M.compare(old, c.base) };
    }

    // ── Opening documents from New / Open ──

    let pendingLoadChoice = null;
    async function requestLoad(text, name, opts) {
        // Can only look: neither a new room nor another document in this one.
        if (readOnly()) return refuseEdit();
        let parsed;
        try { parsed = JSON.parse(text); } catch (err) { host.notify(`Not valid JSON: ${err.message}`, "error"); return false; }
        // A choice made beforehand (📄 → "A file") applies to the next file only, if it comes soon.
        const pending = pendingLoadChoice && Date.now() - pendingLoadChoice.at < 120000 ? pendingLoadChoice : null;
        pendingLoadChoice = null;
        const choice = pending ? pending.choice : await ui.askLoad({ name, current: current ? current.title : "" });
        if (!choice) return false;
        if (choice === "replace") return host.replaceWith(text, name);
        const title = (pending && pending.title) || String(name || "Untitled").replace(/\.(jsonld|json|ttl|nt|nq|trig|rete)$/i, "");
        try {
            const r = await api("POST", "docs", { title, content: parsed });
            await switchTo(r.doc.id);
            host.notify(`Created the shared document “${r.doc.title}”.`, "success");
            return true;
        } catch (err) {
            host.notify(`Could not create the document: ${err.message}`, "error");
            return false;
        }
    }

    async function switchTo(id) {
        try {
            await openDoc(id, ui);
        } catch (err) {
            await handleOpenError(err, id);
        }
    }

    async function handleOpenError(err, id) {
        if (err.code === 4401) {
            session = null;
            writeJson(SESSION_KEY, null);
            await ensureSession(ui);
            return switchTo(id);
        }
        if (err.code === 4403 && session && session.user && session.user.scope && session.user.scope !== id) {
            host.notify("You joined with a guest link: it opens one room only.", "warning");
            return switchTo(session.user.scope);
        }
        if (err.code === 4404) {
            host.notify(`The document “${id}” does not exist (any more). Pick another one.`, "warning");
            writeJson(LAST_DOC_KEY, null);
            const pick = await ui.showDocs({ mustPick: true });
            return switchTo(pick);
        }
        if (err.code === 4429) {
            host.notify("Too many people in this document right now.", "error");
            const pick = await ui.showDocs({ mustPick: true });
            return switchTo(pick);
        }
        throw err;
    }

    /** After a server restart without storage: put my copy back. */
    async function restoreFromCopy() {
        const c = current;
        if (!c) return false;
        const state = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(c.ydoc)));
        await api("POST", "docs", { title: c.title, id: c.id, state });
        await switchTo(c.id);
        return true;
    }

    // ── Controller for the UI ──

    const ctrl = {
        config,
        on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
        user: () => session && session.user,
        doc: () => current,
        status: () => status,
        others,
        logEntries,
        summarize,
        keyForIri,
        iriForKey: key => host.rawToIri(displayIdOfKey(key) || (key === ROOT && current && current.base.root["@id"]) || ""),
        labelOf: (key, obj) => labelOfEntry(key, obj),
        provenance,
        listDocs: () => api("GET", "docs"),
        createDoc: body => api("POST", "docs", body),
        deleteDoc: id => {
            if (current && current.id === id) current.deleting = true;
            return api("DELETE", `docs/${encodeURIComponent(id)}`);
        },
        renameDoc: title => api("PATCH", `docs/${encodeURIComponent(current.id)}`, { title }),
        openDoc: id => switchTo(id),
        history: params => api("GET", `docs/${encodeURIComponent(current.id)}/history?${new URLSearchParams(params)}`),
        versions: () => api("GET", `docs/${encodeURIComponent(current.id)}/versions`),
        saveVersion: (label, note) => api("POST", `docs/${encodeURIComponent(current.id)}/versions`, { label, note }),
        compareVersion,
        restoreVersion,
        revertEntry,
        syncStatus: () => api("GET", "sync"),
        syncNow: () => api("POST", "sync"),
        undo: () => undoRedo("undo"),
        redo: () => undoRedo("redo"),
        canUndo: () => Boolean(current && current.undo.undoStack.length),
        canRedo: () => Boolean(current && current.undo.redoStack.length),
        discardLocalEdit,
        restoreFromCopy,
        pendingRemote: () => Boolean(current && current.pendingRemote),
        /** A link to a room: on a static page it names the server too; with a guest invitation, no password is asked. */
        inviteLink: (id, invite) => {
            const u = new URL(location.href);
            u.search = "";
            u.hash = "";
            if (config.server) u.searchParams.set("server", config.server);
            const doc = id || (current && current.id);
            if (doc) u.searchParams.set("doc", doc);
            if (invite) u.searchParams.set("invite", invite);
            return u.href;
        },
        /** role "read": the guest can look, not edit (the server signs it into the invitation and enforces it). */
        guestInvite: (id, hours, role) => api("POST", `docs/${encodeURIComponent(id)}/invites`, Object.assign({ hours }, role === "read" ? { role: "read" } : {})),
        isReadOnly: readOnly,
        readOnlyText: READ_ONLY_TEXT,
        refuseEdit,
        invitePeople: (id, to) => api("POST", `docs/${encodeURIComponent(id)}/invite`, { to }),
        isGuest: () => Boolean(session && session.user && session.user.scope),
        remote: () => (config.server ? new URL(config.server).host : null),
        leaveServer: () => { closeDoc(); window.CollabBoot.disconnect(); },
        signOut: () => { writeJson(SESSION_KEY, null); closeDoc(); location.reload(); },
        selectIris: iris => {
            const ok = iris.filter(i => host.app.hasNode(i));
            if (!ok.length) { host.notify("Not shown in the current view.", "info"); return; }
            host.app.selectNode(ok[0]);
            ok.slice(1).forEach(i => host.app.selectNode(i, { additive: true }));
        },
        jumpTo: o => {
            const target = o.editing || o.focus || (o.sel && o.sel[0]);
            if (!target) { host.notify(`${o.user.name} has nothing selected.`, "info"); return; }
            if (o.view && o.view !== host.state.view) host.app.setView(o.view);
            setTimeout(() => ctrl.selectIris(o.sel && o.sel.length ? o.sel : [target]), o.view && o.view !== host.state.view ? 400 : 0);
        },
        download: (text, name, mime) => host.app.download(text, name, mime),
        notify: (m, l) => host.notify(m, l),
        setPendingLoadChoice: (choice, title) => { pendingLoadChoice = choice ? { choice, title: title || "", at: Date.now() } : null; },
        openFilePicker: () => {
            const input = document.getElementById("file-open-input");
            input.addEventListener("cancel", () => { pendingLoadChoice = null; }, { once: true });
            input.click();
        },
        currentText: () => host.getText(),
        refreshMarks: applyMarks,
    };

    const ui = createCollabUI(ctrl, host);

    // ── Start ──

    host.setCollab({
        afterLocalApply,
        /** False for someone who can only look: app.applyText / app.mutate refuse before anything changes. */
        canEdit: () => !readOnly(),
        refuseEdit,
        afterRender: () => { if (current && current.ready) applyMarks(); },
        requestLoad,
        ctrl,
    });
    host.editor.enablePresenceGutter();
    ui.mount();

    await ensureSession(ui);
    ctrl.on("signed-out", () => {
        host.notify("Your session expired. Sign in again to keep editing.", "warning");
        ensureSession(ui).then(() => current && switchTo(current.id));
    });
    ctrl.on("closed", ev => {
        if (ev.code === 4401) emit("signed-out");
        else if (ev.code === 4404 && current && !current.deleting) ui.offerRestore();
    });

    const params = startParams;
    let id = params.get("doc");
    if (session.user.scope) id = session.user.scope; // a guest: the room of the invitation
    if (!id) {
        const list = await api("GET", "docs");
        const ids = list.docs.map(d => d.id);
        const last = readJson(LAST_DOC_KEY);
        if (last && ids.includes(last)) id = last;
        else if (ids.length === 1) id = ids[0];
        else if (config.defaultDoc && ids.includes(config.defaultDoc)) id = config.defaultDoc;
        else id = await ui.showDocs({ mustPick: true, list });
    }
    if (params.get("src")) host.notify("?src= is ignored in a shared session: use Open ▸ From URL to bring a document in.", "info");
    await switchTo(id);
    return ctrl;
}

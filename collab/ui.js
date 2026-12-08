/* ==============================================
   Live collaboration — user interface
   ==============================================

   Sign-in, the document picker, the presence bar (sidebar), the 👥 Team tab
   (rooms, activity, versions, people), inviting people to a room (the ones
   online, a link, a guest link), who-made-this in the node details, and the
   "open as a new shared document or replace?" question.

   Names, titles, IRIs and values come from other people: they are only ever
   inserted with textContent (el()), never as HTML.
*/

const VIA = {
    source: ["✎", "source editor"],
    workbench: ["⌂", "workbench"],
    edit: ["⌂", "editor"],
    agent: ["🤖", "AI agent"],
    undo: ["↶", "undo"],
    redo: ["↷", "redo"],
    revert: ["⟲", "revert"],
    restore: ["⟲", "version restored"],
    open: ["📂", "opened a file"],
    create: ["✚", "created"],
    unlogged: ["?", "unlogged"],
};
const SWATCHES = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5"];

function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
}

function button(label, className, onClick, title) {
    const b = el("button", className || "tool-btn", label);
    b.type = "button";
    if (title) b.title = title;
    if (onClick) b.addEventListener("click", e => { e.stopPropagation(); onClick(e); });
    return b;
}

function ago(iso) {
    const t = typeof iso === "number" ? iso : Date.parse(iso);
    if (!t) return "";
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 45) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    if (s < 172800) return "yesterday";
    return new Date(t).toLocaleDateString();
}

function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/);
    return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function short(v, n = 140) {
    if (v === undefined) return "—";
    const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
    return s.length > n ? `${s.slice(0, n)}…` : s;
}

function avatar(user, extra) {
    const a = el("span", `collab-avatar${extra ? ` ${extra}` : ""}`, initials(user.name));
    a.style.background = user.color || "#64748b";
    a.title = user.name;
    return a;
}

/** A modal on the page's modal styles; resolves with whatever close() is given. */
function modal(build, { dismissable = true, wide = false } = {}) {
    return new Promise(resolve => {
        const overlay = el("div", "modal-overlay collab-overlay");
        const box = el("div", `modal collab-modal${wide ? " wide" : ""}`);
        overlay.appendChild(box);
        let done = false;
        const close = value => {
            if (done) return;
            done = true;
            overlay.remove();
            document.removeEventListener("keydown", onKey, true);
            resolve(value);
        };
        const onKey = e => { if (e.key === "Escape" && dismissable) { e.stopPropagation(); close(null); } };
        document.addEventListener("keydown", onKey, true);
        if (dismissable) overlay.addEventListener("click", e => { if (e.target === overlay) close(null); });
        build(box, close);
        document.body.appendChild(overlay);
        const first = box.querySelector("input:not([type=hidden]):not([type=color]), select, button.primary");
        if (first) setTimeout(() => { if (!box.contains(document.activeElement)) first.focus(); }, 30);
    });
}

export function createCollabUI(ctrl, host) {
    let bar = null;
    let pendingBar = null;
    let teamRoot = null;
    let teamTab = "activity";
    let filters = { user: "", node: "", text: "" };
    const expanded = new Set();
    let olderEntries = [];
    let olderDone = false;
    let versionsCache = null;
    let syncCache = null;
    let unseen = 0;
    let toastBuffer = [];
    let toastTimer = null;
    let roomsCache = null;      // the last answer of the server: every room and who is in it
    let roomsKey = "";
    let roomsError = null;
    let roomsBusy = false;
    let inviteBox = null;

    // ── Sign-in ──

    function showLogin({ title, auth, invited, invitedToLook, server, error, last }) {
        return modal((box, close) => {
            const form = el("form", "collab-login");
            form.appendChild(el("h2", "", title || "JSON-LD Explorer"));
            form.appendChild(el("p", "modal-subtitle", invitedToLook
                ? "You were invited to look at a room: you see everything as it happens, and cannot change it. Choose the name the others will see."
                : invited
                ? "You were invited to edit a room. Choose the name the others will see next to your changes."
                : "Shared editing session. Choose the name the others will see next to your changes."));
            if (server) form.appendChild(el("p", "collab-server-line", `Server: ${server}`));
            const name = el("input", "wb-input");
            name.type = "text";
            name.placeholder = "Your name";
            name.maxLength = 40;
            name.autocomplete = "name";
            name.required = true;
            name.value = last && last.name ? last.name : "";
            const pw = el("input", "wb-input");
            pw.type = "password";
            pw.placeholder = "Password";
            pw.autocomplete = "current-password";
            let color = (last && last.color) || SWATCHES[Math.floor(Math.random() * SWATCHES.length)];
            const lName = el("label", "wb-field");
            lName.appendChild(el("span", "", "Name"));
            lName.appendChild(name);
            form.appendChild(lName);
            if (auth) {
                const lPw = el("label", "wb-field");
                lPw.appendChild(el("span", "", "Password"));
                lPw.appendChild(pw);
                form.appendChild(lPw);
            }
            const sw = el("div", "collab-swatches");
            sw.appendChild(el("span", "collab-swatches-label", "Colour"));
            SWATCHES.forEach(c => {
                const b = button("", `collab-swatch${c === color ? " active" : ""}`, () => {
                    color = c;
                    sw.querySelectorAll(".collab-swatch").forEach(x => x.classList.toggle("active", x === b));
                }, c);
                b.style.background = c;
                sw.appendChild(b);
            });
            form.appendChild(sw);
            const err = el("div", "collab-error", error || "");
            form.appendChild(err);
            const actions = el("div", "wb-actions");
            const submit = el("button", "wb-btn primary", "Join");
            submit.type = "submit";
            actions.appendChild(submit);
            if (server) actions.appendChild(button("Work alone instead", "wb-btn", () => close("__leave"), "Forget this server and edit alone in this browser"));
            form.appendChild(actions);
            form.addEventListener("submit", e => {
                e.preventDefault();
                if (!name.value.trim()) { err.textContent = "Choose a name."; name.focus(); return; }
                close({ name: name.value.trim(), password: pw.value, color });
            });
            box.appendChild(form);
            if (error) setTimeout(() => { if (!box.contains(document.activeElement) || document.activeElement === name) (auth && name.value ? pw : name).focus(); }, 40);
        }, { dismissable: false });
    }

    // ── Documents ──

    function showDocs({ mustPick = false, list = null } = {}) {
        const fromBar = !mustPick;
        return modal((box, close) => {
            box.appendChild(el("h2", "", "Shared documents"));
            box.appendChild(el("p", "modal-subtitle", "Everyone signed in to this server can open and edit these documents together."));
            const listBox = el("div", "collab-doc-list");
            box.appendChild(listBox);
            const current = ctrl.doc();

            function render(data) {
                listBox.innerHTML = "";
                if (!data.docs.length) listBox.appendChild(el("p", "panel-empty", "No documents yet. Create the first one below."));
                data.docs.forEach(d => {
                    const row = el("div", `collab-doc${current && current.id === d.id ? " current" : ""}`);
                    const main = el("div", "collab-doc-main");
                    main.appendChild(el("div", "collab-doc-title", d.title || d.id));
                    const meta = [`${d.nodes === undefined ? "?" : d.nodes} node${d.nodes === 1 ? "" : "s"}`];
                    if (d.updatedAt) meta.push(`edited ${ago(d.updatedAt)}${d.updatedBy ? ` by ${d.updatedBy}` : ""}`);
                    main.appendChild(el("div", "collab-doc-meta", meta.join(" · ")));
                    row.appendChild(main);
                    const people = el("div", "collab-doc-people");
                    (d.online || []).forEach(u => people.appendChild(avatar(u, "small")));
                    row.appendChild(people);
                    const actions = el("div", "collab-doc-actions");
                    if (current && current.id === d.id) actions.appendChild(el("span", "muted", "open"));
                    else actions.appendChild(button("Open", "wb-btn primary small", () => close(d.id)));
                    const del = button("Delete", "wb-btn small danger", async () => {
                        if (!del.classList.contains("confirm")) {
                            del.classList.add("confirm");
                            del.textContent = "Really delete?";
                            setTimeout(() => { del.classList.remove("confirm"); del.textContent = "Delete"; }, 4000);
                            return;
                        }
                        try {
                            await ctrl.deleteDoc(d.id);
                            ctrl.notify(`Deleted “${d.title}” (the server keeps a copy in its trash folder).`, "info");
                            if (current && current.id === d.id) { close("__deleted-current"); return; }
                            render(await ctrl.listDocs());
                        } catch (err) { ctrl.notify(err.message, "error"); }
                    }, "Delete this document for everyone");
                    actions.appendChild(del);
                    row.appendChild(actions);
                    row.addEventListener("dblclick", () => { if (!current || current.id !== d.id) close(d.id); });
                    listBox.appendChild(row);
                });
                renderCreate(data.templates || []);
            }

            const createBox = el("form", "collab-create");
            if (!ctrl.isGuest()) box.appendChild(createBox);
            function renderCreate(templates) {
                createBox.innerHTML = "";
                createBox.appendChild(el("h3", "", "New shared document"));
                const row = el("div", "collab-create-row");
                const title = el("input", "wb-input");
                title.placeholder = "Name, e.g. Project ontology";
                title.maxLength = 120;
                const from = el("select", "wb-input");
                [["empty", "Empty"]].concat(templates.filter(t => t.id !== "empty").map(t => [t.id, t.title])).forEach(([v, t]) => from.appendChild(new Option(t, v)));
                if (current) from.appendChild(new Option("A copy of the current document", "__copy"));
                from.appendChild(new Option("A file (JSON-LD, Turtle, .rete…)", "__file"));
                row.appendChild(title);
                row.appendChild(from);
                const submit = el("button", "wb-btn primary", "Create");
                submit.type = "submit";
                row.appendChild(submit);
                createBox.appendChild(row);
                const err = el("div", "collab-error");
                createBox.appendChild(err);
                createBox.onsubmit = async e => {
                    e.preventDefault();
                    const name = title.value.trim();
                    if (from.value === "__file") {
                        ctrl.setPendingLoadChoice("new", name);
                        close(null);
                        ctrl.openFilePicker();
                        return;
                    }
                    if (!name) { err.textContent = "Give it a name."; title.focus(); return; }
                    const body = { title: name };
                    if (from.value === "__copy") body.content = ctrl.currentText();
                    else body.template = from.value;
                    try {
                        const r = await ctrl.createDoc(body);
                        close(r.doc.id);
                    } catch (er) { err.textContent = er.message; }
                };
            }

            if (list) render(list);
            else ctrl.listDocs().then(render, err => listBox.appendChild(el("div", "collab-error", err.message)));
            if (!mustPick) {
                const actions = el("div", "wb-actions");
                actions.appendChild(button("Close", "wb-btn", () => close(null)));
                box.appendChild(actions);
            }
        }, { dismissable: !mustPick, wide: true }).then(id => {
            if (id === "__deleted-current") return showDocs({ mustPick: true }).then(pick => { ctrl.openDoc(pick); return pick; });
            if (id && fromBar && (!ctrl.doc() || ctrl.doc().id !== id)) ctrl.openDoc(id);
            return id;
        });
    }

    function askLoad({ name, current }) {
        return modal((box, close) => {
            box.appendChild(el("h2", "", `Open “${name || "document"}”`));
            box.appendChild(el("p", "modal-subtitle", "You are in a shared document. Open this one as a new shared document, or replace the current one for everyone (the change is logged and can be reverted)."));
            const actions = el("div", "wb-actions collab-choice");
            actions.appendChild(button("As a new shared document", "wb-btn primary", () => close("new")));
            actions.appendChild(button(`Replace “${current}” for everyone`, "wb-btn danger", () => close("replace")));
            actions.appendChild(button("Cancel", "wb-btn", () => close(null)));
            box.appendChild(actions);
        });
    }

    function askText(title, label, value, placeholder) {
        return modal((box, close) => {
            const form = el("form");
            form.appendChild(el("h2", "", title));
            const l = el("label", "wb-field");
            l.appendChild(el("span", "", label));
            const input = el("input", "wb-input");
            input.value = value || "";
            input.placeholder = placeholder || "";
            input.maxLength = 120;
            l.appendChild(input);
            form.appendChild(l);
            const actions = el("div", "wb-actions");
            const ok = el("button", "wb-btn primary", "OK");
            ok.type = "submit";
            actions.appendChild(ok);
            actions.appendChild(button("Cancel", "wb-btn", () => close(null)));
            form.appendChild(actions);
            form.addEventListener("submit", e => { e.preventDefault(); close(input.value.trim() || null); });
            box.appendChild(form);
        });
    }

    async function saveVersionDialog() {
        const label = await askText("Save a version", "Label", "", "e.g. Reviewed draft");
        if (!label) return;
        try {
            const r = await ctrl.saveVersion(label, "");
            versionsCache = null;
            ctrl.notify(`Saved version “${r.version.label}”${ctrl.config.hf ? " — committing it to the Hugging Face dataset" : ""}.`, "success");
            if (teamTab === "versions") renderTeam();
        } catch (err) { ctrl.notify(err.message, "error"); }
    }

    // ── Presence bar (sidebar) ──

    function mount() {
        document.body.classList.add("collab-on");
        const header = document.getElementById("sidebar-header");
        bar = el("div", "collab-bar");
        bar.id = "collab-bar";
        header.appendChild(bar);
        pendingBar = el("div", "collab-pending");
        pendingBar.hidden = true;
        header.appendChild(pendingBar);
        buildBar();

        host.ui.setToolTabs(host.ui.getToolTabs().filter(t => t.id !== "__team__").concat([{ id: "__team__", label: "👥 Team", render: c => { unseen = 0; host.ui.updateToolBadge("__team__", null); c.appendChild(teamRoot); renderTeam(); } }]));
        teamRoot = el("div", "tool-root team-root");
        host.ui.setDetailsExtension(detailsExtension);

        ctrl.on("status", renderBar);
        ctrl.on("doc", () => { olderEntries = []; olderDone = false; versionsCache = null; renderBar(); renderTeam(); });
        ctrl.on("presence", () => { renderBar(); if (teamTab === "people") renderTeamIfVisible(); if (teamTab === "rooms" && isTeamVisible()) refreshRooms(); refreshDetailsSoon(); });
        ctrl.on("invited", showInvitation);
        // People come and go in the other rooms too: ask again while the list is on screen.
        setInterval(() => { if (teamTab === "rooms" && isTeamVisible() && !document.hidden) refreshRooms(); }, 5000);
        ctrl.on("log", () => { if (teamTab === "activity") renderTeamIfVisible(); });
        ctrl.on("prov", refreshDetailsSoon);
        ctrl.on("pending", renderPending);
        ctrl.on("remote-entry", remoteToast);
        renderBar();
    }

    let detailsTimer = null;
    function refreshDetailsSoon() {
        clearTimeout(detailsTimer);
        detailsTimer = setTimeout(() => host.ui.refreshNodeDetails(), 150);
    }

    let barStatus = null;
    let barRole = null;
    let barPeople = null;

    /** Can this person only look? What they say of themselves (presence), or what the server said of them (the rooms list). */
    function onlyLooks(user) {
        if (!user) return false;
        if (user.role === "read" || user.readOnly) return true;
        const d = ctrl.doc();
        const room = roomsCache && d ? roomsCache.docs.find(x => x.id === d.id) : null;
        return Boolean(room && (room.online || []).some(u => u.id === user.id && u.readOnly));
    }
    let menu = null;

    function buildBar() {
        barStatus = button("", "collab-status", () => openTeam("people"));
        bar.appendChild(barStatus);
        barRole = el("span", "collab-role-badge", "👁 You can look, not edit");
        barRole.id = "collab-role-badge";
        barRole.hidden = true;
        bar.appendChild(barRole);
        barPeople = el("div", "collab-people");
        bar.appendChild(barPeople);
        bar.appendChild(button("👥", "collab-icon-btn", () => openTeam("activity"), "Team: activity, versions, people"));
        bar.appendChild(button("🚪", "collab-icon-btn", () => openTeam("rooms"), "Rooms: who is editing where, open a new room, invite people"));
        bar.appendChild(button("📄", "collab-icon-btn", () => showDocs(), "Shared documents"));
        const menuWrap = el("div", "collab-menu-wrap");
        menu = el("div", "file-menu collab-menu");
        menuWrap.appendChild(button("⋯", "collab-icon-btn", () => { fillMenu(); menu.classList.toggle("open"); }, "More"));
        menuWrap.appendChild(menu);
        bar.appendChild(menuWrap);
        document.addEventListener("click", e => { if (!menuWrap.contains(e.target)) menu.classList.remove("open"); });
    }

    function fillMenu() {
        menu.innerHTML = "";
        const item = (title, sub, fn) => {
            const b = el("button");
            b.type = "button";
            b.appendChild(el("strong", "", title));
            if (sub) b.appendChild(el("span", "", sub));
            b.addEventListener("click", () => { menu.classList.remove("open"); fn(); });
            menu.appendChild(b);
        };
        const looks = ctrl.isReadOnly();
        item("Invite people…", looks ? "a link to this room" : "the ones online, a link, or a guest link", () => inviteDialog(ctrl.doc()));
        if (!ctrl.isGuest()) item("New room…", "a new shared document, then invite people", newRoomDialog);
        if (host.getCanvas()) item("Cast my view…", "the others see the graph as you do", () => host.getCanvas().castView());
        // Someone who can only look gets no entry for what would change the room.
        if (!looks) item("Save a version…", "a named snapshot everyone can restore", saveVersionDialog);
        if (!looks) item("Rename document…", ctrl.doc() ? ctrl.doc().title : "", async () => {
            const t = await askText("Rename the document", "Name", ctrl.doc() ? ctrl.doc().title : "");
            if (t) { try { await ctrl.renameDoc(t); } catch (err) { ctrl.notify(err.message, "error"); } }
        });
        if (!looks) item("Undo my last change", "Ctrl+Z — only your own changes", () => ctrl.undo());
        item("Download the history", "every change as JSON", downloadHistory);
        item(`Sign out (${ctrl.user() ? ctrl.user().name : ""})`, "", () => ctrl.signOut());
        if (ctrl.remote()) item("Leave this server", `${ctrl.remote()} — edit alone again`, () => ctrl.leaveServer());
    }

    function renderBar() {
        if (!bar) return;
        const st = ctrl.status();
        const labels = { connected: "Live", syncing: "Syncing…", connecting: "Connecting…", offline: "Offline", slow: "Waiting for the server…" };
        barStatus.className = `collab-status ${st}`;
        barStatus.title = st === "offline" ? "Offline: your edits are kept and sync when the connection returns." : "Connection to the shared session — click for the people here";
        barStatus.innerHTML = "";
        barStatus.appendChild(el("span", "collab-dot"));
        barStatus.appendChild(el("span", "", labels[st] || st));
        barRole.hidden = !ctrl.isReadOnly();
        barRole.title = ctrl.readOnlyText;
        barPeople.innerHTML = "";
        const seen = new Set();
        ctrl.others().sort((a, b) => (a.self ? -1 : b.self ? 1 : 0)).forEach(o => {
            if (seen.has(o.user.id)) return;
            seen.add(o.user.id);
            const a = avatar(o.user, `${o.self ? "self" : o.typing ? "typing" : ""}${onlyLooks(o.user) ? " looks" : ""}`);
            a.title = o.self ? `${o.user.name} (you${onlyLooks(o.user) ? ", can only look" : ""})` : `${o.user.name}${onlyLooks(o.user) ? " — can only look" : ""}${o.typing ? " — typing" : ""}${o.focus ? ` — on ${label(o.focus)}` : ""}\nClick: go to what they look at`;
            if (!o.self) { a.classList.add("clickable"); a.addEventListener("click", () => ctrl.jumpTo(o)); }
            barPeople.appendChild(a);
        });
        const docName = document.getElementById("doc-name");
        if (docName && ctrl.doc()) docName.title = `Shared document “${ctrl.doc().title}” (${ctrl.doc().id})`;
    }

    function renderPending(on) {
        if (!pendingBar) return;
        pendingBar.hidden = !on;
        pendingBar.innerHTML = "";
        if (!on) return;
        pendingBar.appendChild(el("span", "", "Others changed the document while you were typing. Your text merges with their changes as soon as it is valid JSON."));
        pendingBar.appendChild(button("Discard my edit", "tool-btn", () => ctrl.discardLocalEdit()));
    }

    // ── Rooms and invitations ──
    // A room is a shared document: the people in it edit it together.

    function copyText(text, said) {
        const done = () => ctrl.notify(said, "success");
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => window.prompt("Copy this link", text));
        else window.prompt("Copy this link", text);
    }

    async function refreshRooms() {
        if (roomsBusy) return;
        roomsBusy = true;
        try {
            const data = await ctrl.listDocs();
            const key = JSON.stringify(data.docs.map(d => [d.id, d.title, d.nodes, d.updatedAt, d.online]));
            roomsError = null;
            if (key !== roomsKey || !roomsCache) {
                roomsCache = data;
                roomsKey = key;
                if (teamTab === "rooms" || teamTab === "people") renderTeamIfVisible();
            }
        } catch (err) {
            if (roomsError !== err.message) { roomsError = err.message; if (teamTab === "rooms") renderTeamIfVisible(); }
        } finally {
            roomsBusy = false;
        }
    }

    function personChip(u, me) {
        const chip = el("span", "team-chip");
        chip.appendChild(avatar(u, "small"));
        chip.appendChild(el("span", "", `${u.name}${me ? " (you)" : ""}${u.guest ? " · guest" : ""}${u.readOnly ? " · can only look" : ""}`));
        return chip;
    }

    function renderRooms(body) {
        const me = ctrl.user();
        const current = ctrl.doc();
        const guest = ctrl.isGuest();
        const head = el("div", "team-rooms-head");
        const docs = roomsCache ? roomsCache.docs : [];
        const everyone = new Set();
        docs.forEach(d => (d.online || []).forEach(u => everyone.add(u.id || u.name)));
        head.appendChild(el("div", "agents-detail-title", roomsCache
            ? `${docs.length} room${docs.length === 1 ? "" : "s"} · ${everyone.size} ${everyone.size === 1 ? "person" : "people"} editing now`
            : "Rooms"));
        const actions = el("div", "team-actions");
        if (!guest) actions.appendChild(button("＋ New room", "tool-btn primary", newRoomDialog, "A new shared document; you can invite people right after"));
        if (current) actions.appendChild(button("Invite to this room", "tool-btn", () => inviteDialog(current), ctrl.isReadOnly() ? "A link to this room" : "Ask people who are online, or send a link"));
        head.appendChild(actions);
        body.appendChild(head);
        if (roomsError) body.appendChild(el("div", "collab-error", roomsError));
        if (!roomsCache) {
            body.appendChild(el("p", "panel-empty", "Loading the rooms…"));
            refreshRooms();
            return;
        }
        const list = el("div", "team-rooms");
        // The room I am in first, then the ones with people, then the rest by last edit.
        const rank = d => (current && d.id === current.id ? 0 : (d.online || []).length ? 1 : 2);
        docs.slice().sort((a, b) => rank(a) - rank(b)).forEach(d => {
            const here = Boolean(current && d.id === current.id);
            const row = el("div", `team-room${here ? " current" : ""}`);
            row.dataset.room = d.id;
            const main = el("div", "team-room-main");
            const title = el("div", "team-room-title", d.title || d.id);
            if (here) title.appendChild(el("span", "team-room-here", "you are here"));
            main.appendChild(title);
            const meta = [`${d.nodes === undefined ? "?" : d.nodes} node${d.nodes === 1 ? "" : "s"}`];
            if (d.updatedAt) meta.push(`edited ${ago(d.updatedAt)}${d.updatedBy ? ` by ${d.updatedBy}` : ""}`);
            main.appendChild(el("div", "collab-doc-meta", meta.join(" · ")));
            const people = el("div", "team-room-people");
            const online = d.online || [];
            if (!online.length) people.appendChild(el("span", "muted", "Nobody here now"));
            online.forEach(u => people.appendChild(personChip(u, me && u.id === me.id)));
            main.appendChild(people);
            row.appendChild(main);
            const acts = el("div", "team-room-actions");
            if (!here) acts.appendChild(button("Join", "tool-btn primary", () => ctrl.openDoc(d.id), "Leave the current room and edit this one"));
            acts.appendChild(button("Invite", "tool-btn", () => inviteDialog(d), "Ask people who are online, or send a link"));
            row.appendChild(acts);
            list.appendChild(row);
        });
        body.appendChild(list);
        if (guest) body.appendChild(el("p", "muted team-note", ctrl.isReadOnly() ? "You joined with a read-only guest link: it opens this room only, and you can look, not edit." : "You joined with a guest link: it opens this room only."));
        refreshRooms();
    }

    function newRoomDialog() {
        const templates = (roomsCache && roomsCache.templates) || [];
        return modal((box, close) => {
            const form = el("form", "collab-create");
            form.appendChild(el("h2", "", "New room"));
            form.appendChild(el("p", "modal-subtitle", "A room is a shared document. You move to it, and can invite people right after."));
            const lName = el("label", "wb-field");
            lName.appendChild(el("span", "", "Name"));
            const title = el("input", "wb-input");
            title.placeholder = "e.g. Project ontology";
            title.maxLength = 120;
            lName.appendChild(title);
            form.appendChild(lName);
            const lFrom = el("label", "wb-field");
            lFrom.appendChild(el("span", "", "Starts with"));
            const from = el("select", "wb-input");
            [["empty", "Empty"]].concat(templates.filter(t => t.id !== "empty").map(t => [t.id, t.title])).forEach(([v, t]) => from.appendChild(new Option(t, v)));
            if (ctrl.doc()) from.appendChild(new Option("A copy of the current document", "__copy"));
            lFrom.appendChild(from);
            form.appendChild(lFrom);
            const err = el("div", "collab-error");
            form.appendChild(err);
            const actions = el("div", "wb-actions");
            const submit = el("button", "wb-btn primary", "Create and invite…");
            submit.type = "submit";
            actions.appendChild(submit);
            actions.appendChild(button("Cancel", "wb-btn", () => close(null)));
            form.appendChild(actions);
            form.addEventListener("submit", async e => {
                e.preventDefault();
                const name = title.value.trim();
                if (!name) { err.textContent = "Give it a name."; title.focus(); return; }
                const body = { title: name };
                if (from.value === "__copy") body.content = ctrl.currentText();
                else body.template = from.value;
                submit.disabled = true;
                try {
                    const r = await ctrl.createDoc(body);
                    close(r.doc);
                } catch (er) { err.textContent = er.message; submit.disabled = false; }
            });
            box.appendChild(form);
        }).then(async doc => {
            if (!doc) return null;
            roomsCache = null;
            await ctrl.openDoc(doc.id);
            inviteDialog(doc);
            return doc;
        });
    }

    function linkRow(value, said) {
        const row = el("div", "collab-link-row");
        const input = el("input", "wb-input");
        input.readOnly = true;
        input.value = value;
        input.addEventListener("focus", () => input.select());
        row.appendChild(input);
        row.appendChild(button("Copy", "wb-btn small", () => copyText(input.value, said)));
        return row;
    }

    function inviteDialog(doc) {
        if (!doc) return Promise.resolve(null);
        const me = ctrl.user();
        return modal((box, close) => {
            box.classList.add("collab-invite-dialog");
            box.appendChild(el("h2", "", `Invite people to “${doc.title || doc.id}”`));

            // 1. People who are editing another room right now (asking them is not for someone who can only look).
            const online = el("div", "team-people");
            if (!ctrl.isReadOnly()) {
                box.appendChild(el("h3", "", "Online now"));
                online.appendChild(el("p", "muted", "Looking who is online…"));
                box.appendChild(online);
            }
            if (!ctrl.isReadOnly()) ctrl.listDocs().then(data => {
                online.innerHTML = "";
                const here = new Set(((data.docs.find(d => d.id === doc.id) || {}).online || []).map(u => u.id));
                const people = new Map();
                data.docs.forEach(d => {
                    if (d.id === doc.id) return;
                    (d.online || []).forEach(u => { if (u.id && u.id !== me.id && !here.has(u.id) && !u.guest && !people.has(u.id)) people.set(u.id, { user: u, room: d.title || d.id }); });
                });
                if (!people.size) {
                    online.appendChild(el("p", "muted", here.size > 1 ? "Everyone who is online is already in this room." : "Nobody else is online in another room right now. Send a link instead."));
                    return;
                }
                people.forEach(({ user, room }) => {
                    const row = el("div", "team-person");
                    row.appendChild(avatar(user));
                    const t = el("div", "team-person-main");
                    t.appendChild(el("strong", "", user.name));
                    t.appendChild(el("div", "muted", `in “${room}”`));
                    row.appendChild(t);
                    const b = button("Invite", "wb-btn small primary", async () => {
                        b.disabled = true;
                        try {
                            const r = await ctrl.invitePeople(doc.id, [user.id]);
                            b.textContent = r.sent ? "Invited ✓" : "Left already";
                        } catch (err) { b.disabled = false; ctrl.notify(err.message, "error"); }
                    }, `${user.name} sees an invitation with a Join button`);
                    row.appendChild(b);
                    online.appendChild(row);
                });
            }, err => { online.innerHTML = ""; online.appendChild(el("div", "collab-error", err.message)); });

            // 2. A link to the room.
            box.appendChild(el("h3", "", "A link"));
            box.appendChild(el("p", "modal-subtitle", ctrl.config.auth
                ? "Opens this room. People choose a name and enter the password: send it to them apart from the link."
                : "Opens this room. This server has no password: anyone with the link can edit."));
            box.appendChild(linkRow(ctrl.inviteLink(doc.id), "Link copied."));

            // 3. A guest link: no password, this room only, for a while.
            if (ctrl.config.auth && !ctrl.isGuest()) {
                box.appendChild(el("h3", "", "A guest link, without the password"));
                box.appendChild(el("p", "modal-subtitle", "Anyone who has this link can come into this room, and only this room, until it expires. They never learn the password. To end every guest link early, change the server's password."));
                const row = el("div", "collab-link-row");
                // What the guest may do: signed into the link by the server, which also enforces it.
                const role = el("select", "wb-input collab-invite-role");
                role.title = "What someone who opens the link may do";
                [["edit", "Can edit"], ["read", "Can only look"]].forEach(([v, t]) => role.appendChild(new Option(t, v)));
                role.value = "edit";
                row.appendChild(role);
                const roleNote = el("p", "muted collab-invite-role-note");
                const sayRole = () => {
                    roleNote.textContent = role.value === "read"
                        ? "Can only look: they see the document, the canvas and everyone's changes as they happen, and cannot change anything in the room — not the document, not the drawings and notes, not where the nodes are, not the saved views, no versions. Their name, selection and mouse are shown to the others. The server enforces it."
                        : "Can edit: the same as someone who signed in with the password, in this room only.";
                };
                role.addEventListener("change", sayRole);
                sayRole();
                const hours = el("select", "wb-input");
                [[1, "Valid for 1 hour"], [24, "Valid for 1 day"], [168, "Valid for 7 days"], [720, "Valid for 30 days"]].forEach(([h, t]) => hours.appendChild(new Option(t, String(h))));
                hours.value = "24";
                row.appendChild(hours);
                const out = el("div", "collab-guest-out");
                const make = button("Create guest link", "wb-btn small", async () => {
                    make.disabled = true;
                    try {
                        const wanted = role.value;
                        const r = await ctrl.guestInvite(doc.id, Number(hours.value), wanted);
                        out.innerHTML = "";
                        // A server from before roles answers without one: its link lets the guest edit.
                        if (wanted === "read" && r.role !== "read") {
                            out.appendChild(el("div", "collab-error", "This server is older than read-only guest links: it would have made a link that can edit, so none is shown. Update the server, or choose “Can edit”."));
                        } else {
                            out.dataset.role = r.role === "read" ? "read" : "edit";
                            out.appendChild(linkRow(ctrl.inviteLink(doc.id, r.invite), "Guest link copied."));
                            out.appendChild(el("div", "muted", `${r.role === "read" ? "Can only look" : "Can edit"} · expires ${new Date(r.expiresAt).toLocaleString()}.`));
                        }
                    } catch (err) { ctrl.notify(err.message, "error"); }
                    make.disabled = false;
                });
                row.appendChild(make);
                box.appendChild(row);
                box.appendChild(roleNote);
                box.appendChild(out);
            }
            const actions = el("div", "wb-actions");
            actions.appendChild(button("Done", "wb-btn primary", () => close(null)));
            box.appendChild(actions);
        }, { wide: true });
    }

    /** Someone asks me to come to their room. */
    function showInvitation(notice) {
        if (!bar || !notice || !notice.doc) return;
        if (inviteBox) inviteBox.remove();
        const box = el("div", "collab-invitation");
        inviteBox = box;
        const from = notice.from || { name: "Someone" };
        box.appendChild(avatar(from, "small"));
        box.appendChild(el("span", "collab-invitation-text", `${from.name} invites you to “${notice.doc.title || notice.doc.id}”`));
        const dismiss = () => { box.remove(); if (inviteBox === box) inviteBox = null; };
        box.appendChild(button("Join", "tool-btn primary", () => { dismiss(); ctrl.openDoc(notice.doc.id); }));
        box.appendChild(button("Not now", "tool-btn", dismiss));
        bar.parentNode.insertBefore(box, bar.nextSibling);
        ctrl.notify(`${from.name} invites you to “${notice.doc.title || notice.doc.id}”.`, "info");
        setTimeout(dismiss, 120000);
    }

    function offerRestore() {
        ctrl.notify("This document is no longer on the server (it restarted without storage?). Team tab → Put my copy back.", "warning");
        teamTab = "activity";
        openTeam("activity");
        const box = el("div", "collab-restore");
        box.appendChild(el("span", "", "The server no longer has this document. Your browser still has a full copy, with its history."));
        box.appendChild(button("Put my copy back", "tool-btn primary", async () => {
            try { await ctrl.restoreFromCopy(); ctrl.notify("Restored the document on the server from your copy.", "success"); } catch (err) { ctrl.notify(err.message, "error"); }
        }));
        teamRoot.prepend(box);
    }

    function remoteToast(e) {
        toastBuffer.push(e);
        if (!isTeamVisible()) { unseen += 1; host.ui.updateToolBadge("__team__", unseen, null); }
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            const list = toastBuffer;
            toastBuffer = [];
            if (!list.length) return;
            const names = [...new Set(list.map(x => (x.user ? x.user.name : "Someone")))];
            const msg = list.length === 1
                ? `${names[0]}: ${list[0].what || ctrl.summarize(list[0])}`
                : `${names.join(", ")}: ${list.length} changes`;
            host.notify(msg.length > 160 ? `${msg.slice(0, 157)}…` : msg, "info");
        }, 600);
    }

    // ── Node details: who made this ──

    function label(iri) {
        const key = ctrl.keyForIri(iri);
        return key ? ctrl.labelOf(key) : iri;
    }

    function detailsExtension(nodeId, container) {
        const key = ctrl.keyForIri(nodeId);
        const viewers = ctrl.others().filter(o => !o.self && (o.sel.includes(nodeId) || o.editing === nodeId));
        if (!key && !viewers.length) return;
        const box = el("div", "detail-callout collab-provenance");
        if (viewers.length) {
            const row = el("div", "collab-prov-row");
            viewers.forEach(o => row.appendChild(avatar(o.user, "small")));
            row.appendChild(el("span", "", `${viewers.map(o => o.user.name).join(", ")} ${viewers.some(o => o.editing === nodeId && o.typing) ? "editing" : "looking at"} this node now`));
            box.appendChild(row);
        }
        const p = key ? ctrl.provenance(key) : null;
        if (p) {
            if (p.createdBy) box.appendChild(el("div", "collab-prov-line", `✚ Created by ${p.createdBy} · ${ago(p.createdAt)}`));
            if (p.updatedBy && p.updatedAt !== p.createdAt) box.appendChild(el("div", "collab-prov-line", `✎ Last edited by ${p.updatedBy} · ${ago(p.updatedAt)}${p.edits > 1 ? ` · ${p.edits} edits` : ""}`));
            if (p.contributors && p.contributors.length > 1) box.appendChild(el("div", "collab-prov-line muted", `Contributors: ${p.contributors.join(", ")}`));
        }
        if (key) {
            const b = button("History of this node", "node-action-btn", () => { filters = { user: "", node: key, text: "" }; openTeam("activity"); }, "Every change to this node: who, when, before and after");
            box.appendChild(b);
        }
        container.prepend(box);
    }

    // ── Team tab ──

    function isTeamVisible() {
        return Boolean(teamRoot && teamRoot.isConnected && teamRoot.offsetParent !== null);
    }

    function renderTeamIfVisible() {
        if (isTeamVisible()) renderTeam();
    }

    function openTeam(tab) {
        if (tab) teamTab = tab;
        host.ui.openDataTab("__team__");
        renderTeam();
    }

    function renderTeam() {
        if (!teamRoot) return;
        const scroll = teamRoot.querySelector(".team-body") ? teamRoot.querySelector(".team-body").scrollTop : 0;
        teamRoot.innerHTML = "";
        const bar = el("div", "tool-bar team-tabs");
        [["rooms", "Rooms"], ["activity", "Activity"], ["versions", "Versions"], ["people", "People"]].forEach(([k, t]) => {
            bar.appendChild(button(t, `tool-btn${teamTab === k ? " active" : ""}`, () => { teamTab = k; renderTeam(); }));
        });
        const d = ctrl.doc();
        bar.appendChild(el("span", "tool-summary", d ? `“${d.title}” · ${ctrl.status() === "connected" ? "live" : ctrl.status()}` : ""));
        teamRoot.appendChild(bar);
        const body = el("div", "team-body");
        teamRoot.appendChild(body);
        if (teamTab === "rooms") renderRooms(body);
        else if (teamTab === "activity") renderActivity(body);
        else if (teamTab === "versions") renderVersions(body);
        else renderPeople(body);
        body.scrollTop = scroll;
    }

    function matches(e) {
        if (filters.user && (!e.user || e.user.name !== filters.user)) return false;
        if (filters.node && !(e.nodes || []).some(n => n.key === filters.node)) return false;
        if (filters.text) {
            const t = filters.text.toLowerCase();
            const hay = `${e.what || ""} ${(e.nodes || []).map(n => n.id).join(" ")} ${e.user ? e.user.name : ""}`.toLowerCase();
            if (!hay.includes(t)) return false;
        }
        return true;
    }

    function renderActivity(body) {
        const live = ctrl.logEntries();
        const seen = new Set(live.map(e => e.id));
        const all = live.concat(olderEntries.filter(e => !seen.has(e.id)));
        const controls = el("div", "tool-bar team-filters");
        const who = el("select", "tool-select");
        who.appendChild(new Option("Everyone", ""));
        [...new Set(all.map(e => e.user && e.user.name).filter(Boolean))].sort().forEach(n => who.appendChild(new Option(n, n)));
        who.value = filters.user;
        who.addEventListener("change", () => { filters.user = who.value; renderTeam(); });
        controls.appendChild(who);
        const search = el("input", "tool-input");
        search.type = "search";
        search.placeholder = "Filter: node, text…";
        search.value = filters.text;
        search.addEventListener("input", () => { filters.text = search.value; clearTimeout(search._t); search._t = setTimeout(renderTeam, 250); });
        controls.appendChild(search);
        const sel = host.ui.getSelectedNode();
        if (filters.node) {
            const chip = button(`Node: ${ctrl.labelOf(filters.node)} ✕`, "agents-chip active", () => { filters.node = ""; renderTeam(); }, "Show every node again");
            controls.appendChild(chip);
        } else if (sel && ctrl.keyForIri(sel)) {
            controls.appendChild(button("Only the selected node", "tool-btn", () => { filters.node = ctrl.keyForIri(sel); renderTeam(); }));
        }
        if (!ctrl.isReadOnly()) controls.appendChild(button("↶ Undo mine", "tool-btn", () => ctrl.undo(), "Undo your own last change (Ctrl+Z)"));
        controls.appendChild(button("Download", "tool-btn", downloadHistory, "The full history of this document as JSON"));
        body.appendChild(controls);

        const shown = all.filter(matches);
        if (!shown.length) body.appendChild(el("p", "panel-empty", all.length ? "No change matches the filter." : "No changes yet. Every edit — by you, the others or an AI agent — appears here with who made it, when, and the nodes before and after."));
        const list = el("div", "team-log");
        shown.slice(0, 300).forEach(e => list.appendChild(entryRow(e)));
        body.appendChild(list);
        if (!olderDone) {
            body.appendChild(button("Load older changes", "tool-btn team-more", async () => {
                try {
                    const oldest = all.length ? all[all.length - 1].at : null;
                    const r = await ctrl.history(Object.assign({ limit: 200 }, oldest ? { before: oldest } : {}, filters.node ? { node: filters.node } : {}));
                    const ids = new Set(all.map(e => e.id));
                    const fresh = r.entries.filter(e => !ids.has(e.id));
                    if (!fresh.length) olderDone = true;
                    olderEntries = olderEntries.concat(fresh);
                    renderTeam();
                } catch (err) { ctrl.notify(err.message, "error"); }
            }, "The server keeps every change in history.jsonl"));
        }
    }

    function entryRow(e) {
        const row = el("div", `team-entry${expanded.has(e.id) ? " open" : ""}`);
        const head = el("div", "team-entry-head");
        head.appendChild(avatar(e.user || { name: "?" }, "small"));
        const main = el("div", "team-entry-main");
        const line1 = el("div", "team-entry-line");
        line1.appendChild(el("strong", "", e.user ? e.user.name : "Someone"));
        const via = VIA[e.via] || ["•", e.via || "edit"];
        line1.appendChild(el("span", "team-via", `${via[0]} ${e.tool ? `${via[1]} · ${e.tool}` : via[1]}`));
        line1.appendChild(el("span", "team-time", ago(e.at)));
        line1.lastChild.title = new Date(e.at).toLocaleString();
        if (e.edits > 1) line1.appendChild(el("span", "team-edits", `${e.edits} edits`));
        main.appendChild(line1);
        main.appendChild(el("div", "team-what", e.what || ctrl.summarize(e)));
        const chips = el("div", "team-chips");
        (e.nodes || []).slice(0, 12).forEach(n => {
            const c = button(`${n.op === "+" ? "+" : n.op === "-" ? "−" : "~"} ${n.id}`, `agents-chip op-${n.op === "+" ? "add" : n.op === "-" ? "del" : "chg"}`, () => {
                const iri = ctrl.iriForKey(n.key);
                if (iri) ctrl.selectIris([iri]); else ctrl.notify(`${n.id} is not in the graph now.`, "info");
            }, n.key);
            chips.appendChild(c);
        });
        if ((e.nodes || []).length > 12 || e.more) chips.appendChild(el("span", "muted", `+${(e.nodes.length - 12 > 0 ? e.nodes.length - 12 : 0) + (e.more || 0)} more`));
        (e.context || []).forEach(x => chips.appendChild(el("span", "agents-chip ctx", `${x.op === "+" ? "+" : x.op === "-" ? "−" : "~"} ${x.key}:`)));
        main.appendChild(chips);
        head.appendChild(main);
        head.addEventListener("click", () => { if (expanded.has(e.id)) expanded.delete(e.id); else expanded.add(e.id); renderTeam(); });
        row.appendChild(head);
        if (expanded.has(e.id)) row.appendChild(entryDetail(e));
        return row;
    }

    function entryDetail(e) {
        const box = el("div", "team-entry-detail");
        box.appendChild(el("div", "muted", `${new Date(e.at).toLocaleString()}${e.server && e.server.user && e.server.user.name !== (e.user && e.user.name) ? ` · signed in as ${e.server.user.name}` : ""}`));
        (e.nodes || []).forEach(n => {
            const nb = el("div", "team-node-diff");
            nb.appendChild(el("div", "team-node-title", `${n.op === "+" ? "Added" : n.op === "-" ? "Removed" : "Changed"} ${n.id}${n.restored ? " (brought back)" : ""}`));
            const table = el("table", "data-table team-diff");
            const before = n.before && !n.before.truncated ? n.before : null;
            const after = n.after && !n.after.truncated ? n.after : null;
            if ((n.before && n.before.truncated) || (n.after && n.after.truncated)) nb.appendChild(el("div", "muted", "Too large to keep in the log; see the versions."));
            const props = n.op === "~" ? (n.props || Object.keys(Object.assign({}, before, after))) : Object.keys(after || before || {});
            props.slice(0, 40).forEach(p => {
                const tr = el("tr");
                tr.appendChild(el("td", "team-prop", p));
                if (n.op !== "+") tr.appendChild(el("td", "team-before", short(before ? before[p] : undefined)));
                if (n.op !== "-") tr.appendChild(el("td", "team-after", short(after ? after[p] : undefined)));
                table.appendChild(tr);
            });
            nb.appendChild(table);
            box.appendChild(nb);
        });
        (e.context || []).forEach(x => box.appendChild(el("div", "team-ctx", `@context ${x.op === "+" ? "added" : x.op === "-" ? "removed" : "changed"} ${x.key}: ${short(x.before)} → ${short(x.after)}`)));
        const actions = el("div", "team-actions");
        const iris = (e.nodes || []).filter(n => n.op !== "-").map(n => ctrl.iriForKey(n.key)).filter(Boolean);
        if (iris.length) actions.appendChild(button("Select these nodes", "tool-btn", () => ctrl.selectIris(iris)));
        if (((e.nodes || []).length || (e.context || []).length) && !ctrl.isReadOnly()) {
            actions.appendChild(button("Revert this change", "tool-btn", () => {
                if (ctrl.revertEntry(e)) ctrl.notify("Reverted. The revert is in the log too.", "success");
            }, "Put these nodes (and prefixes) back as they were before this change. Later edits to the same nodes are undone too."));
        }
        box.appendChild(actions);
        return box;
    }

    async function downloadHistory() {
        const d = ctrl.doc();
        if (!d) return;
        try {
            const r = await ctrl.history({ limit: 2000 });
            const entries = r.entries.length ? r.entries : ctrl.logEntries();
            ctrl.download(JSON.stringify({ document: d.title, id: d.id, exported: new Date().toISOString(), total: r.total, entries }, null, 2), `${d.id}-history.json`, "application/json");
        } catch (err) { ctrl.notify(err.message, "error"); }
    }

    function renderVersions(body) {
        const bar = el("div", "tool-bar");
        const looks = ctrl.isReadOnly();
        if (!looks) bar.appendChild(button("Save a version…", "tool-btn primary", saveVersionDialog));
        const hf = ctrl.config.hf;
        if (hf) {
            const s = el("span", "tool-summary");
            s.appendChild(document.createTextNode("Committed to "));
            const a = el("a", "", hf.repo);
            a.href = hf.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            s.appendChild(a);
            s.appendChild(document.createTextNode(` every ${hf.minutes} min${hf.nodeFiles ? " (one file per node)" : ""}`));
            bar.appendChild(s);
            if (!looks) bar.appendChild(button("Commit now", "tool-btn", async () => {
                try { const r = await ctrl.syncNow(); syncCache = r.hf; ctrl.notify(r.commit ? "Committed to the Hugging Face dataset." : "Nothing new to commit.", "success"); renderTeam(); } catch (err) { ctrl.notify(err.message, "error"); }
            }));
        } else {
            bar.appendChild(el("span", "tool-summary", "Versions are kept on the server. Set HF_TOKEN and HF_DATASET to also commit them to a Hugging Face dataset."));
        }
        body.appendChild(bar);
        if (syncCache && syncCache.lastError) body.appendChild(el("div", "collab-error", `Last commit failed: ${syncCache.lastError}`));
        else if (syncCache && syncCache.lastCommitAt) body.appendChild(el("div", "muted team-sync", `Last commit ${ago(syncCache.lastCommitAt)} · ${syncCache.pending} file(s) waiting`));
        const list = el("div", "team-versions");
        body.appendChild(list);
        const out = el("div", "team-compare");
        body.appendChild(out);
        const draw = versions => {
            list.innerHTML = "";
            if (!versions.length) { list.appendChild(el("p", "panel-empty", `No versions yet. Save one with a label${ctrl.config.autoVersionMinutes ? `; the server also keeps a snapshot every ${ctrl.config.autoVersionMinutes} minutes of activity` : ""}.`)); return; }
            const table = el("table", "data-table");
            const hr = el("tr");
            ["Version", "By", "When", "Nodes", ""].forEach(h => hr.appendChild(el("th", "", h)));
            table.appendChild(hr);
            versions.forEach(v => {
                const tr = el("tr", v.auto ? "muted-row" : "");
                const name = el("td");
                name.appendChild(el("strong", "", v.label));
                if (v.auto) name.appendChild(el("span", "agents-badge earlier", "auto"));
                tr.appendChild(name);
                tr.appendChild(el("td", "", v.by ? v.by.name : ""));
                const when = el("td", "muted", ago(v.at));
                when.title = new Date(v.at).toLocaleString();
                tr.appendChild(when);
                tr.appendChild(el("td", "num", String(v.nodes)));
                const act = el("td", "team-version-actions");
                act.appendChild(button("Compare", "tool-btn", async () => {
                    try {
                        const r = await ctrl.compareVersion(v);
                        drawCompare(out, r);
                    } catch (err) { ctrl.notify(err.message, "error"); }
                }, "What changed between this version and now"));
                if (!looks) act.appendChild(button("Restore", "tool-btn", async () => {
                    try { if (await ctrl.restoreVersion(v)) ctrl.notify(`Restored “${v.label}”. Undo with Ctrl+Z, or restore another version.`, "success"); } catch (err) { ctrl.notify(err.message, "error"); }
                }, "Make the document as it was in this version (for everyone; logged)"));
                act.appendChild(button("⬇", "tool-btn", async () => {
                    const r = await ctrl.compareVersion(v);
                    ctrl.download(JSON.stringify(r.version.doc, null, 2) + "\n", `${ctrl.doc().id}-${v.id}.jsonld`, "application/ld+json");
                }, "Download this version"));
                tr.appendChild(act);
                table.appendChild(tr);
            });
            const wrap = el("div", "data-table-wrapper static");
            wrap.appendChild(table);
            list.appendChild(wrap);
        };
        if (versionsCache) draw(versionsCache);
        else ctrl.versions().then(r => { versionsCache = r.versions; draw(versionsCache); }, err => list.appendChild(el("div", "collab-error", err.message)));
        if (hf && !syncCache) ctrl.syncStatus().then(r => { syncCache = r.hf; if (teamTab === "versions" && (syncCache.lastCommitAt || syncCache.lastError)) renderTeam(); }, () => {});
    }

    function drawCompare(out, { version, change }) {
        out.innerHTML = "";
        out.appendChild(el("div", "agents-detail-title", `“${version.label}” → now: ${change.nodes.filter(n => n.op === "+").length} added, ${change.nodes.filter(n => n.op === "~").length} changed, ${change.nodes.filter(n => n.op === "-").length} removed${change.context.length ? `, ${change.context.length} prefix change(s)` : ""}`));
        const chips = el("div", "team-chips");
        change.nodes.slice(0, 200).forEach(n => {
            chips.appendChild(button(`${n.op === "+" ? "+" : n.op === "-" ? "−" : "~"} ${ctrl.labelOf(n.key, n.after || n.before)}`, `agents-chip op-${n.op === "+" ? "add" : n.op === "-" ? "del" : "chg"}`, () => {
                const iri = ctrl.iriForKey(n.key);
                if (iri) ctrl.selectIris([iri]);
            }, n.props ? `Changed: ${n.props.join(", ")}` : ""));
        });
        change.context.forEach(x => chips.appendChild(el("span", "agents-chip ctx", `${x.op === "+" ? "+" : x.op === "-" ? "−" : "~"} ${x.key}:`)));
        if (!change.nodes.length && !change.context.length) chips.appendChild(el("span", "muted", "Identical to the current document."));
        out.appendChild(chips);
    }

    function renderPeople(body) {
        const now = ctrl.others();
        // The server knows who can only look (the rooms list): ask it when this list is shown.
        refreshRooms();
        body.appendChild(el("div", "agents-detail-title", `Here now (${new Set(now.map(o => o.user.id)).size})`));
        const list = el("div", "team-people");
        now.forEach(o => {
            const row = el("div", "team-person");
            row.appendChild(avatar(o.user, o.self ? "self" : ""));
            const t = el("div", "team-person-main");
            t.appendChild(el("strong", "", `${o.user.name}${o.self ? " (you, this tab)" : ""}`));
            if (onlyLooks(o.user)) {
                row.dataset.role = "read";
                const badge = el("span", "agents-badge read collab-role-chip", "👁 can only look");
                badge.title = "Joined with a read-only guest link: sees everything, changes nothing in the room";
                t.appendChild(badge);
            }
            const what = [];
            if (o.typing) what.push("typing in the source");
            if (o.editing) what.push(`in the source at ${label(o.editing)}`);
            else if (o.focus) what.push(`looking at ${label(o.focus)}${o.sel.length > 1 ? ` (+${o.sel.length - 1})` : ""}`);
            if (o.view === "schema") what.push("schema view");
            t.appendChild(el("div", "muted", what.join(" · ") || "browsing"));
            row.appendChild(t);
            if (!o.self && (o.focus || o.editing)) row.appendChild(button("Go there", "tool-btn", () => ctrl.jumpTo(o)));
            list.appendChild(row);
        });
        body.appendChild(list);
        const counts = new Map();
        ctrl.logEntries().forEach(e => {
            const n = e.user ? e.user.name : "?";
            const c = counts.get(n) || { changes: 0, added: 0, color: e.user && e.user.color, last: e.at };
            c.changes += e.edits || 1;
            c.added += (e.nodes || []).filter(x => x.op === "+").length;
            counts.set(n, c);
        });
        if (counts.size) {
            body.appendChild(el("div", "agents-detail-title", "Contributions (recent history)"));
            const table = el("table", "data-table");
            const hr = el("tr");
            ["Person", "Edits", "Nodes added", "Last change"].forEach(h => hr.appendChild(el("th", "", h)));
            table.appendChild(hr);
            [...counts.entries()].sort((a, b) => b[1].changes - a[1].changes).forEach(([n, c]) => {
                const tr = el("tr");
                const td = el("td");
                td.appendChild(avatar({ name: n, color: c.color }, "small"));
                td.appendChild(document.createTextNode(` ${n}`));
                tr.appendChild(td);
                tr.appendChild(el("td", "num", String(c.changes)));
                tr.appendChild(el("td", "num", String(c.added)));
                tr.appendChild(el("td", "muted", ago(c.last)));
                tr.addEventListener("click", () => { filters = { user: n, node: "", text: "" }; teamTab = "activity"; renderTeam(); });
                table.appendChild(tr);
            });
            const wrap = el("div", "data-table-wrapper static");
            wrap.appendChild(table);
            body.appendChild(wrap);
        }
    }

    return { mount, showLogin, showDocs, askLoad, offerRestore, openTeam, inviteDialog, newRoomDialog };
}

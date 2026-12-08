/* ==============================================
   JSON-LD Explorer — guided tour for newcomers
   ==============================================

   createTour(app) → { start(), stop(), isRunning(), current() }

   A step dims the page, puts a frame around one real element (it follows
   the element while panels open, the window resizes…) and shows a small card
   next to it. A step can ask for panels to be open (sidebar, source editor,
   workbench, Data & tools): they are opened for that step and everything is
   put back as it was when the tour ends. A step whose element is missing or
   not on screen is skipped. Some steps show the real thing while they are up:
   the welcome page, the layout menu, the right-click menu, the Agents tab.
   The panel lock (js/panel-lock.js) is lifted for the time of the tour, or the
   panels could not be opened for their steps.

   The tour is started from the help modal (ℹ → Take the tour) and offered
   once to a first-time visitor (a small card in a corner of the graph; never
   started on its own). All text is set with textContent.
*/

function createTour(app) {
    const STORAGE_KEY = "jsonld-editor:tour";
    const GAP = 12;       // between the frame and the card
    const MARGIN = 8;     // between the card and the edge of the window
    const PAD = 6;        // around the element inside the frame

    const $ = id => document.getElementById(id);
    const phoneQuery = window.matchMedia("(max-width: 760px)");
    const isCollab = () => Boolean(app && app.isCollab && app.isCollab());

    // ── Panels a step may need ───────────────
    // Opened and closed the way a person does it: with the panel's own toggle.

    const collapsed = id => { const e = $(id); return !e || e.classList.contains("collapsed"); };
    const click = id => { const e = $(id); if (e) e.click(); };
    const PANELS = {
        sidebar: { isOpen: () => !collapsed("sidebar"), toggle: () => click("sidebar-toggle"), drawer: true },
        editor: { isOpen: () => !collapsed("jsonld-editor-wrapper"), toggle: () => click("jsonld-editor-toggle"), drawer: true },
        workbench: { isOpen: () => !collapsed("workbench-wrapper"), toggle: () => click("workbench-toggle"), drawer: true },
        data: { isOpen: () => !collapsed("data-panel"), toggle: () => click("data-panel-header"), drawer: false },
    };

    // ── The steps ────────────────────────────
    // targets: groups of selectors, tried in order; the frame goes around every
    // visible element of the first group that has one. phone: false leaves the
    // step out below 760 px. place: the sides to try first for the card.
    // when: a step that only makes sense if this is true (asked at the start and
    // again when the step comes). enter / leave: show the real thing (a menu, a
    // tab, the welcome page) for the time of the step, and put it away after.

    let menuTimer = null;
    let openedCanvasMenu = false;
    let openedWelcome = false;
    let tabBefore = null;

    const dataPanel = () => $("data-panel");
    const agentsTab = () => { const p = dataPanel(); return p ? p.querySelector('.data-tab[data-type="__agents__"]') : null; };

    const STEPS = [
        {
            id: "welcome",
            title: "Welcome to JSON-LD Explorer",
            text: "This is an editor for linked data: things, and the links between them, kept in one JSON-LD file. A visit starts on this page: examples to open, the graphs you worked on (kept in this browser, with a small picture of each), a way to join other people, and every tool one click away. 🏠 next to the title brings the page back.",
            phoneText: "This is an editor for linked data: things, and the links between them, kept in one JSON-LD file. A visit starts on this page: examples, the graphs you worked on, and every tool one tap away. 🏠 next to the title brings it back.",
            targets: [[".modal.welcome"], ["#graph-container"]],
            // Show the real page (the tour closed it when it started).
            enter() {
                const w = app && app.welcome;
                if (!w || !w.open || (w.isOpen && w.isOpen())) return;
                w.open();
                openedWelcome = true;
                // The page takes the focus when it opens: the tour's card keeps it.
                setTimeout(() => { if (running && openedWelcome && card) card.focus({ preventScroll: true }); }, 80);
            },
            leave() {
                const w = app && app.welcome;
                if (openedWelcome && w && w.close) w.close();
                openedWelcome = false;
            },
        },
        {
            id: "files",
            title: "Start, open and save",
            text: "New starts from a template or the sample. Open reads a file from your computer or from a web address: JSON-LD, Turtle and other RDF, or a .rete graph, of which you can bring just a part. Export saves your work as JSON-LD, Turtle, a Mermaid diagram and more. Your work is also kept in this browser as you go.",
            phoneText: "New starts from a template or the sample. Open reads a file or a web address. Export saves your work as JSON-LD, Turtle and other formats. Your work is also kept in this browser as you go.",
            targets: [["#file-bar .file-menu-wrap"]],
            needs: ["sidebar"],
        },
        {
            id: "graph",
            title: "The graph",
            text: "Each circle is one thing in your document and each line is a link between two things. Things of the same class sit together in a coloured area, with one band for all the links between two classes. Click a circle to select it. Drag the background to move around and scroll to zoom; the small map in the corner shows where you are.",
            phoneText: "Each circle is one thing in your document and each line is a link between two things. Things of the same class sit together in a coloured area. Tap a circle to select it: a small bar shows its name, and Details opens its properties.",
            targets: [["#graph-container"]],
        },
        {
            id: "details",
            title: "What a node says",
            text: "When you click a node, its type and its properties are listed here. Edit in JSON-LD takes you to the place in the text where that node is written.",
            targets: [["#details-container"]],
            needs: ["sidebar"],
            phone: false,
        },
        {
            id: "views",
            title: "Other ways to look at it",
            text: "🧬 shows the kinds of things (classes) and how they relate, instead of every single thing. ▭ draws the nodes as boxes with their values inside. 🌐 also shows things the document only points to.",
            targets: [["#toggle-schema", "#toggle-diagram", "#toggle-external"]],
        },
        {
            id: "layouts",
            title: "Arrange the nodes",
            text: "⊞ arranges the nodes. Areas by class gives every class its own area; Layers puts what a node points to above it; the others make a circle, rings, a hive plot or a grid. Under them: the class areas on or off, and curved or square links instead of straight ones. Saved views keeps an arrangement under a name (every node's place, the link style, the zoom): click the name to come back to it.",
            phoneText: "⊞ arranges the nodes: Areas by class, Layers, a circle, a grid… Under them: curved or square links. Saved views keeps an arrangement under a name: tap the name to come back to it.",
            targets: [["#layout-toggle", "#layout-menu"]],
            place: ["left", "bottom", "top"],
            enter() { const m = $("layout-menu"); if (m) m.classList.add("visible"); },
            leave() { const m = $("layout-menu"); if (m) m.classList.remove("visible"); },
        },
        {
            id: "menu",
            title: "Right-click the graph",
            text: "A right-click on the graph opens this menu where the mouse is. Add a class, an instance or a property. Write text on the canvas, draw with the pen (✏️ in the buttons does it too, and ✋ moves nodes), or put a picture or a video there. Right-click a link to tag it with a short label. Texts, drawings and pictures are notes on the picture: they are not part of your data.",
            targets: [[".canvas-menu"], ["#graph-container"]],
            place: ["right", "left"],
            phone: false,
            // Show the real menu: ask the graph for it the way a right-click does.
            enter(changed) {
                clearTimeout(menuTimer);
                menuTimer = setTimeout(() => {
                    if (!running || !currentStep || currentStep.id !== "menu" || document.querySelector(".canvas-menu")) return;
                    const sc = $("sigma-container");
                    const r = visibleRect(sc);
                    if (!r) return;
                    sc.dispatchEvent(new MouseEvent("contextmenu", {
                        bubbles: true, cancelable: true, view: window, button: 2,
                        clientX: r.left + Math.min(r.width * 0.2, 160), clientY: r.top + Math.min(r.height * 0.12, 90),
                    }));
                    openedCanvasMenu = Boolean(document.querySelector(".canvas-menu"));
                }, changed ? 520 : 60);
            },
            leave() {
                clearTimeout(menuTimer);
                // The menu closes on a press anywhere outside it.
                if (openedCanvasMenu && document.querySelector(".canvas-menu")) {
                    const Ev = window.PointerEvent || MouseEvent;
                    document.body.dispatchEvent(new Ev(window.PointerEvent ? "pointerdown" : "mousedown", { bubbles: true }));
                }
                openedCanvasMenu = false;
            },
        },
        {
            id: "editor",
            title: "The text behind the graph",
            text: "This is your document as text. Type here and the graph follows; change something anywhere else and the text follows. Ctrl+Space suggests terms, Wrap keeps long lines in view, and Ctrl+Z takes back any change.",
            phoneText: "This is your document as text, as JSON-LD or Turtle. Type here and the graph follows; change something anywhere else and the text follows. SPARQL and SHACL open here too, to ask questions of the data and to check it against rules.",
            targets: [["#jsonld-editor-panel"]],
            needs: ["editor"],
        },
        {
            id: "sections",
            title: "JSON-LD, Turtle, SPARQL, SHACL",
            text: "JSON-LD and Turtle are two ways of writing the same data: switch whenever you like. SPARQL opens a place to ask questions of your data; an answer that is itself a graph (CONSTRUCT) can be shown in the graph. SHACL opens a place to write rules and check the data against them: the nodes that break a rule are ringed on the graph.",
            targets: [["#jsonld-editor-header .fmt-switch"]],
            needs: ["editor"],
            place: ["bottom", "right"],
            phone: false,
        },
        {
            id: "workbench",
            title: "The workbench",
            text: "Find looks up words that already exist for what you want to say (a person, a title, a date…), so you can reuse them instead of making up your own. Create adds a class, a property or an instance with a short form.",
            targets: [["#workbench-panel"]],
            needs: ["workbench"],
        },
        {
            id: "data",
            title: "Data & tools",
            text: () => "Classes lists the kinds of things in your document with their colours: click one for its nodes as a table. Problems points out mistakes and offers fixes. SPARQL and SHACL are here as well. A result that names nodes can be shown on the graph, and ⧉ moves this panel to a window of its own."
                + (isCollab() ? " 👥 Team shows who is here and who changed what." : ""),
            phoneText: () => "Classes lists the kinds of things in your document: tap one for its nodes as a table. Problems points out mistakes and offers fixes. SPARQL and SHACL ask questions and check rules."
                + (isCollab() ? " 👥 Team shows who is here and who changed what." : ""),
            targets: [["#data-panel"]],
            needs: ["data"],
            place: ["top"],
        },
        {
            id: "agents",
            title: "AI agents",
            text: "🤖 Agents lets an AI assistant in your browser use the editor for you: this tab shows whether one can reach it, lets you allow edits or only reading, and lists every call it makes. While an agent works you see it on the graph like a person in a room: a violet cursor named 🤖 Agent, a ring on each node it added or changed, and a chip that counts what it did.",
            targets: [["#data-panel"]],
            needs: ["data"],
            place: ["top"],
            phone: false,
            when: () => Boolean(agentsTab() && app && app.ui && app.ui.openDataTab),
            // Show the tab itself, and go back to the one that was open.
            enter() {
                const panel = dataPanel();
                const active = panel && panel.querySelector(".data-tab.active");
                tabBefore = active && active.dataset.type !== "__agents__" ? active.dataset.type : null;
                app.ui.openDataTab("__agents__");
                const tab = agentsTab();
                if (tab && tab.scrollIntoView) tab.scrollIntoView({ block: "nearest", inline: "nearest" });
            },
            leave() {
                if (tabBefore && dataPanel() && !collapsed("data-panel")) app.ui.openDataTab(tabBefore);
                tabBefore = null;
            },
        },
        {
            id: "together",
            title: "Edit together",
            text: "To work on the same graph with other people, click 👥 Together and paste the address of a collaboration server. You then get rooms (a room is a shared graph), links to invite others, everyone's mouse and drawings on the same canvas, and you can cast your view so everyone sees what you see.",
            targets: [["#collab-connect-btn"]],
            needs: ["sidebar"],
        },
        {
            id: "session",
            title: "You are editing together",
            text: "This bar shows the people who are here with you: everyone works on the same graph at once. 👥 Team in Data & tools has the rooms, the invitations and the list of changes. Right-click the graph to cast your view to everyone.",
            targets: [["#collab-bar"]],
            needs: ["sidebar"],
        },
        {
            id: "lock",
            title: "Keep the graph in view",
            text: "The tabs on the edges open and close the side panels. 🔓 under them is a lock: while it is on, a closed panel stays closed until you open it yourself, so the graph stays in full view while an agent, or anything else, works on it.",
            targets: [["#jsonld-editor-toggle", ".panel-lock.on-right"], ["#workbench-toggle", ".panel-lock.on-left"]],
            phone: false,
            when: () => Boolean(window.PanelLock),
        },
        {
            id: "end",
            title: "Settings and help",
            text: "⚙ Settings has the switches, under a few headings: the grid, the minimap and the links of the graph, sounds, the editor, what agents may do, the dark theme. ℹ opens the help, with a button to take this tour again. Try things out: Ctrl+Z in the text takes back a change.",
            phoneText: "⚙ Settings has the switches: the grid, the minimap, the links, the dark theme… ℹ opens the help, with a button to take this tour again.",
            targets: [["#settings-btn", "#info-btn"]],
        },
    ];

    // ── State ────────────────────────────────

    let running = false;
    let active = [];            // the steps of this run
    let currentStep = null;
    let enteredStep = null;     // the step whose enter() ran (its leave() is owed)
    let initial = null;         // which panels were open when the tour started
    let phone = false;
    let seq = 0;                // cancels a step change that is still waiting
    let frame = null;
    let lastLayout = "";
    let opener = null;          // where the focus was
    let blocker = null;
    let spot = null;
    let card = null;
    let titleEl = null;
    let textEl = null;
    let countEl = null;
    let backBtn = null;
    let nextBtn = null;
    let skipBtn = null;
    let offerEl = null;
    let relock = false;         // the panel lock was on: put it back at the end
    let lockTimer = null;

    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function button(label, className, fn) {
        const b = el("button", className, label);
        b.type = "button";
        b.addEventListener("click", fn);
        return b;
    }

    // ── Where a step's element is ────────────

    /** The element's box, or null when it is not there for a person to see. */
    function visibleRect(e) {
        if (!e || !e.isConnected || e.closest("[hidden]")) return null;
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return null;
        const r = e.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) return null;
        if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) return null;
        return r;
    }

    function targetElements(step) {
        for (const group of step.targets) {
            const found = [];
            group.forEach(sel => document.querySelectorAll(sel).forEach(e => { if (visibleRect(e)) found.push(e); }));
            if (found.length) return found;
        }
        return [];
    }

    function targetRect(step) {
        const elems = targetElements(step);
        if (!elems.length) return null;
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        elems.forEach(e => {
            const q = e.getBoundingClientRect();
            l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
        });
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        l = Math.max(4, l - PAD); t = Math.max(4, t - PAD);
        r = Math.min(vw - 4, r + PAD); b = Math.min(vh - 4, b + PAD);
        return { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t };
    }

    /** Could this step ever show here? (Panels may still be closed: only what is not in the page, or hidden for good.) */
    function exists(step) {
        if (step.when && !step.when()) return false;
        return step.targets.some(group => group.some(sel => [...document.querySelectorAll(sel)].some(e => !e.closest("[hidden]"))));
    }

    // ── Layout: the frame and the card ───────

    function placeCard(rect, cw, ch, prefer) {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const clampX = x => Math.max(MARGIN, Math.min(x, vw - MARGIN - cw));
        const clampY = y => Math.max(MARGIN, Math.min(y, vh - MARGIN - ch));
        const room = {
            right: vw - rect.right - GAP - MARGIN,
            left: rect.left - GAP - MARGIN,
            bottom: vh - rect.bottom - GAP - MARGIN,
            top: rect.top - GAP - MARGIN,
        };
        const order = (prefer || []).concat(["right", "left", "bottom", "top"]);
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        for (const side of order) {
            if (side === "right" || side === "left") {
                if (room[side] < cw) continue;
                // Next to a tall element: near its top. Next to a small one: centred on it.
                const top = clampY(rect.height > ch ? rect.top + 8 : cy - ch / 2);
                return { side, left: side === "right" ? rect.right + GAP : rect.left - GAP - cw, top };
            }
            if (room[side] < ch) continue;
            return { side, left: clampX(cx - cw / 2), top: side === "bottom" ? rect.bottom + GAP : rect.top - GAP - ch };
        }
        // No room around it (the element fills the window): inside it, at the bottom.
        return { side: "inside", left: clampX(cx - cw / 2), top: clampY(Math.min(rect.bottom, vh) - ch - 24) };
    }

    function layout() {
        if (!running || !currentStep) return;
        const rect = targetRect(currentStep);
        if (!rect) return;   // gone for a moment (a panel is moving): keep the last place
        const cw = card.offsetWidth;
        const ch = card.offsetHeight;
        const p = placeCard(rect, cw, ch, currentStep.place);
        const key = [rect.left, rect.top, rect.width, rect.height, p.left, p.top].map(Math.round).join(",");
        if (key === lastLayout) return;
        lastLayout = key;
        spot.style.left = `${Math.round(rect.left)}px`;
        spot.style.top = `${Math.round(rect.top)}px`;
        spot.style.width = `${Math.round(rect.width)}px`;
        spot.style.height = `${Math.round(rect.height)}px`;
        card.style.left = `${Math.round(p.left)}px`;
        card.style.top = `${Math.round(p.top)}px`;
        card.dataset.side = p.side;
    }

    // Panels slide, the window resizes, lists fill in: measure on every frame while the tour is open.
    function loop() {
        if (!running) return;
        layout();
        frame = requestAnimationFrame(loop);
    }

    // ── Panels ───────────────────────────────

    /** Open what the step needs, close what only an earlier step needed. Returns true when something moved. */
    function ensurePanels(needs) {
        let changed = false;
        const want = name => needs.includes(name) || ((phone && PANELS[name].drawer) ? false : initial[name]);
        const names = Object.keys(PANELS);
        names.filter(n => !want(n)).concat(names.filter(n => want(n))).forEach(name => {
            if (PANELS[name].isOpen() !== want(name)) { PANELS[name].toggle(); changed = true; }
        });
        return changed;
    }

    function restorePanels() {
        if (!initial) return;
        Object.keys(PANELS).forEach(name => {
            if (PANELS[name].isOpen() !== initial[name]) PANELS[name].toggle();
        });
    }

    // ── The panel lock ───────────────────────
    // While it is on, a panel that anything but the person opens is closed again:
    // the tour could not show the editor or the workbench. It is lifted for the
    // tour and put back a moment after (once the panels are as they were).

    const LOCK_KEY = "jsonld-editor:panels-locked";

    function liftLock() {
        const lock = window.PanelLock;
        if (lockTimer) { clearTimeout(lockTimer); lockTimer = null; }   // still owed from a tour that just ended
        else relock = Boolean(lock && lock.isLocked());
        if (!relock) return;
        lock.set(false);
        // A page closed in the middle of the tour comes back locked.
        try { localStorage.setItem(LOCK_KEY, "1"); } catch (_) { /* storage blocked */ }
    }

    function restoreLock() {
        if (!relock) return;
        lockTimer = setTimeout(() => {
            lockTimer = null;
            relock = false;
            if (window.PanelLock) window.PanelLock.set(true);
        }, 400);
    }

    // ── Steps ────────────────────────────────

    function leaveEntered() {
        const s = enteredStep;
        enteredStep = null;
        if (s && s.leave) { try { s.leave(); } catch (err) { console.warn("tour:", err); } }
    }

    function waitVisible(step, ms, token) {
        const until = Date.now() + ms;
        return new Promise(resolve => {
            (function check() {
                if (token !== seq || !running) { resolve(false); return; }
                if (targetRect(step)) { resolve(true); return; }
                if (Date.now() > until) { resolve(false); return; }
                setTimeout(check, 30);
            })();
        });
    }

    /** Go to step i, or the nearest one after it (dir 1) / before it (dir -1) that can be shown. */
    async function show(i, dir) {
        const token = ++seq;
        leaveEntered();
        while (i >= 0 && i < active.length) {
            const step = active[i];
            const wanted = !step.when || step.when();
            const changed = wanted && ensurePanels(step.needs || []);
            const ok = wanted && await waitVisible(step, changed ? 1000 : 200, token);
            if (token !== seq || !running) return;
            if (ok) { render(step, changed); return; }
            // Not on screen here (hidden in a shared session, another layout…): leave it out.
            active.splice(i, 1);
            if (dir < 0) i -= 1;
        }
        if (token !== seq || !running) return;
        if (i >= active.length || !currentStep || !active.includes(currentStep)) { stop(); return; }
        // Nothing before this one: stay.
        show(active.indexOf(currentStep), 1);
    }

    function render(step, changed) {
        currentStep = step;
        const i = active.indexOf(step);
        const last = i === active.length - 1;
        const text = (phone && step.phoneText) || step.text;
        titleEl.textContent = step.title;
        textEl.textContent = typeof text === "function" ? text() : text;
        countEl.textContent = `Step ${i + 1} of ${active.length}`;
        backBtn.disabled = i === 0;
        nextBtn.textContent = last ? "Done" : "Next";
        skipBtn.hidden = last;
        card.dataset.step = step.id;
        if (step.enter) { enteredStep = step; try { step.enter(changed); } catch (err) { console.warn("tour:", err); } }
        if (!card.contains(document.activeElement) || document.activeElement.disabled) card.focus({ preventScroll: true });
        lastLayout = "";
        layout();
        card.classList.add("tour-ready");
        spot.classList.add("tour-ready");
    }

    function next() {
        if (!running || !currentStep) return;
        show(active.indexOf(currentStep) + 1, 1);
    }

    function back() {
        if (!running || !currentStep) return;
        const i = active.indexOf(currentStep);
        if (i > 0) show(i - 1, -1);
    }

    // ── Keyboard and pointer while the tour is open ──

    function onKey(e) {
        if (!running) return;
        // The page's own shortcuts wait until the tour is closed.
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); stop(); return; }
        if (e.key === "Tab") {
            const items = [...card.querySelectorAll("button")].filter(b => !b.disabled && !b.hidden);
            if (!items.length) return;
            const at = items.indexOf(document.activeElement);
            e.preventDefault();
            items[(at + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "ArrowRight") { e.preventDefault(); next(); return; }
        if (e.key === "ArrowLeft") { e.preventDefault(); back(); return; }
        if (e.key === "Enter") {
            // On one of the card's buttons, Enter presses that button.
            if (e.target && e.target.tagName === "BUTTON" && card.contains(e.target)) return;
            e.preventDefault();
            next();
        }
    }

    // A press on the tour must not reach the page (its menus close on any press outside them).
    function onPress(e) {
        if (!running) return;
        if (e.target instanceof Node && (card.contains(e.target) || blocker.contains(e.target))) e.stopPropagation();
    }

    function build() {
        if (card) return;
        blocker = el("div", "tour-blocker");
        blocker.setAttribute("aria-hidden", "true");
        spot = el("div", "tour-spot");
        spot.setAttribute("aria-hidden", "true");

        card = el("div", "tour-card");
        card.setAttribute("role", "dialog");
        card.setAttribute("aria-modal", "true");
        card.setAttribute("aria-labelledby", "tour-title");
        card.setAttribute("aria-describedby", "tour-text");
        card.tabIndex = -1;

        const body = el("div", "tour-body");
        body.setAttribute("aria-live", "polite");
        body.setAttribute("aria-atomic", "true");
        titleEl = el("h3", "tour-title");
        titleEl.id = "tour-title";
        textEl = el("p", "tour-text");
        textEl.id = "tour-text";
        body.appendChild(titleEl);
        body.appendChild(textEl);
        card.appendChild(body);

        const foot = el("div", "tour-foot");
        countEl = el("span", "tour-count");
        foot.appendChild(countEl);
        const actions = el("div", "tour-actions");
        skipBtn = button("Skip", "tour-skip", () => stop());
        skipBtn.title = "End the tour (Esc)";
        backBtn = button("Back", "wb-btn tour-back", () => back());
        nextBtn = button("Next", "wb-btn primary tour-next", () => next());
        actions.appendChild(skipBtn);
        actions.appendChild(backBtn);
        actions.appendChild(nextBtn);
        foot.appendChild(actions);
        card.appendChild(foot);
        card.appendChild(el("p", "tour-keys", "← → to move · Esc to close"));

        [card, blocker].forEach(n => n.addEventListener("click", e => e.stopPropagation()));
    }

    // ── Start / stop ─────────────────────────

    function remember() {
        try { localStorage.setItem(STORAGE_KEY, "done"); } catch (_) { /* storage blocked */ }
    }

    function seen() {
        try { return Boolean(localStorage.getItem(STORAGE_KEY)); } catch (_) { return true; }
    }

    function start() {
        if (running) return true;
        // The help modal and the welcome page are where the tour is started from: close them.
        // Any other dialog comes first.
        const info = $("info-modal-overlay");
        if (info) info.classList.add("hidden");
        const welcome = app && app.welcome;
        if (welcome && welcome.isOpen && welcome.isOpen()) welcome.close();
        if (document.querySelector(".modal-overlay:not(.hidden)")) return false;
        phone = phoneQuery.matches;
        active = STEPS.filter(s => (!phone || s.phone !== false) && exists(s));
        if (!active.length) return false;

        hideOffer();
        remember();
        build();
        opener = document.activeElement;
        liftLock();
        initial = {};
        Object.keys(PANELS).forEach(name => { initial[name] = PANELS[name].isOpen(); });
        currentStep = null;
        enteredStep = null;
        lastLayout = "";
        card.classList.remove("tour-ready");
        spot.classList.remove("tour-ready");
        document.body.appendChild(blocker);
        document.body.appendChild(spot);
        document.body.appendChild(card);
        running = true;
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("pointerdown", onPress, true);
        window.addEventListener("mousedown", onPress, true);
        show(0, 1);
        frame = requestAnimationFrame(loop);
        return true;
    }

    function stop() {
        if (!running) return;
        seq += 1;
        leaveEntered();
        running = false;
        cancelAnimationFrame(frame);
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("pointerdown", onPress, true);
        window.removeEventListener("mousedown", onPress, true);
        blocker.remove();
        spot.remove();
        card.remove();
        restorePanels();
        restoreLock();
        currentStep = null;
        initial = null;
        if (opener && opener.isConnected && typeof opener.focus === "function") {
            try { opener.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        opener = null;
    }

    // ── The offer to a first-time visitor ────
    // A small card in a corner of the graph: it takes no focus, covers no button
    // and sits under every dialog. Not shown to a browser driven by a script.

    function hideOffer() {
        if (offerEl) { offerEl.remove(); offerEl = null; }
    }

    function showOffer() {
        const host = $("graph-container");
        if (!host || offerEl) return;
        offerEl = el("div", "tour-offer");
        offerEl.setAttribute("role", "region");
        offerEl.setAttribute("aria-label", "Guided tour");
        offerEl.appendChild(el("span", "tour-offer-text", "New here? A short tour shows what you can do."));
        const actions = el("div", "tour-offer-actions");
        actions.appendChild(button("Take the tour", "wb-btn primary tour-offer-start", () => start()));
        actions.appendChild(button("No thanks", "wb-btn tour-offer-dismiss", () => { remember(); hideOffer(); }));
        offerEl.appendChild(actions);
        // The graph's mouse tools are not meant for this card.
        ["pointerdown", "mousedown", "touchstart", "click", "dblclick", "wheel", "contextmenu"].forEach(type => {
            offerEl.addEventListener(type, e => e.stopPropagation());
        });
        host.appendChild(offerEl);
    }

    function maybeOffer(attempt) {
        if (running || offerEl || seen() || navigator.webdriver) return;
        // The welcome page lists the tour: when a visit starts there, that is the offer.
        const welcome = app && app.welcome;
        if (welcome && welcome.wantsStart && welcome.wantsStart() && !isCollab()) return;
        // Never over a dialog (the sign-in of a shared session, "new or replace?"…): try again later.
        if (document.querySelector(".modal-overlay:not(.hidden)")) {
            if (attempt < 40) setTimeout(() => maybeOffer(attempt + 1), 3000);
            return;
        }
        showOffer();
    }

    const infoTourBtn = $("info-tour-btn");
    if (infoTourBtn) infoTourBtn.addEventListener("click", () => start());
    setTimeout(() => maybeOffer(0), 1500);

    return {
        start,
        stop,
        isRunning: () => running,
        /** Where the tour is: { id, index, total }, or null when it is not running. */
        current: () => (running && currentStep ? { id: currentStep.id, index: active.indexOf(currentStep), total: active.length } : null),
    };
}

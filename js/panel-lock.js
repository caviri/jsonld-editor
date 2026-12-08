/**
 * panel-lock.js
 * A lock next to the expanders of the side panels. While it is on, a panel that is
 * closed stays closed unless the person opens it with its own expander: nothing else
 * (an agent's call, a selection, a tool) can make it pop open. Useful to keep the
 * graph in full view while an agent edits it.
 */
(function panelLock() {
    const KEY = "jsonld-editor:panels-locked";
    const panels = [
        { wrap: "jsonld-editor-wrapper", toggle: "jsonld-editor-toggle", closedArrow: "▶" },
        { wrap: "workbench-wrapper", toggle: "workbench-toggle", closedArrow: "◀" },
        { wrap: "data-panel", toggle: "data-panel-header", closedArrow: null },
    ].map(p => Object.assign(p, { el: document.getElementById(p.wrap), btn: document.getElementById(p.toggle) })).filter(p => p.el && p.btn);
    if (!panels.length) return;

    let locked = false;
    try { locked = localStorage.getItem(KEY) === "1"; } catch (_) { /* storage blocked */ }
    const locks = [];

    function show() {
        document.body.classList.toggle("panels-locked", locked);
        locks.forEach(b => {
            b.textContent = locked ? "🔒" : "🔓";
            b.classList.toggle("active", locked);
            b.setAttribute("aria-pressed", String(locked));
            b.title = locked
                ? "Panels are locked: a closed panel stays closed until you open it yourself. Click to unlock"
                : "Lock the panels: keep closed panels closed while an agent (or anything else) works on the graph";
        });
    }

    function set(on) {
        locked = Boolean(on);
        try { localStorage.setItem(KEY, locked ? "1" : "0"); } catch (_) { /* storage blocked */ }
        show();
    }

    // The person's own click or key on an expander opens its panel, lock or not.
    panels.forEach(p => {
        p.byPerson = 0;
        const mark = e => { if (e.isTrusted) p.byPerson = Date.now(); };
        p.btn.addEventListener("pointerdown", mark, true);
        p.btn.addEventListener("keydown", mark, true);
        new MutationObserver(() => {
            if (!locked || p.el.classList.contains("collapsed")) return;
            if (Date.now() - p.byPerson < 800) return;
            // Opened by something else: close it again.
            p.el.classList.add("collapsed");
            const arrow = p.btn.querySelector(".toggle-arrow");
            if (arrow && p.closedArrow) arrow.textContent = p.closedArrow;
        }).observe(p.el, { attributes: true, attributeFilter: ["class"] });
    });

    // One lock under each side expander; they are the same switch.
    ["jsonld-editor-toggle", "workbench-toggle"].forEach(id => {
        const toggle = document.getElementById(id);
        if (!toggle) return;
        const b = document.createElement("button");
        b.type = "button";
        b.className = `panel-lock ${id === "workbench-toggle" ? "on-left" : "on-right"}`;
        b.addEventListener("click", e => { e.stopPropagation(); set(!locked); });
        toggle.insertAdjacentElement("afterend", b);
        locks.push(b);
        const place = () => { b.style.top = `${toggle.offsetTop + toggle.offsetHeight / 2 + 3}px`; };
        place();
        window.addEventListener("resize", place);
        setTimeout(place, 400);
    });

    show();
    window.PanelLock = { isLocked: () => locked, set };
})();

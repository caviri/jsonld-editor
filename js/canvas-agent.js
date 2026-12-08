/* ==============================================
   JSON-LD Graph Visualization — Canvas: the agent on the graph
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   In a room the agent of one person is seen by everyone: what it does is put
   in that person's presence (Yjs awareness, field `agent`), and the others
   draw it as "🤖 Agent (via <name>)". The field is small and changes only
   when the agent does something (a few times a second at most, never with
   a frame): { n, cur, add, chg, tot }
     n      a number that changes with every update
     cur    the node the agent is at, or null
     add    the nodes it added, chg the ones it changed: the 40 latest in all
     tot    [added, changed, removed]: the counts, which may be more than 40
   What arrives is checked before it is used; names and ids reach the page
   only through canvas fillText or textContent.
*/

function createCanvasAgent(core) {
    const { app, graph, container, ctx, toView, nodeRadius, pulse, redraw } = core;

    // ── The agent as one more person on the graph: a cursor with its name where it works,
    //    a ring on what it added or changed, and a chip that counts its contributions ──

    const AGENT_COLOR = "#7c3aed";
    const SHOWN = 6000;                    // how long the cursor stays at a node
    const SENT_MARKS = 40;                 // marks sent to the others (the latest)
    const agentMarks = new Map();          // node id → "added" | "changed"
    let agentCursor = null;                // { id, until }
    let agentRemoved = 0;
    let agentChip = null;
    let agentTimer = null;
    const remote = new Map();              // awareness client → { n, via, marks, tot, cur, until, hidden }
    let remoteTimer = null;

    const live = c => Boolean(c && c.until > Date.now());
    const shownRemote = () => [...remote.values()].filter(r => !r.hidden);
    const counts = (added, changed, removed) => [added ? `${added} added` : "", changed ? `${changed} changed` : "", removed ? `${removed} removed` : ""].filter(Boolean).join(", ");

    function agentChipUpdate() {
        const n = agentMarks.size;
        const others = shownRemote().filter(r => r.marks.size || r.tot[2] || live(r));
        const mine = n || agentRemoved || agentCursor;
        if (!mine && !others.length) { if (agentChip) agentChip.hidden = true; return; }
        if (!agentChip) {
            agentChip = document.createElement("div");
            agentChip.id = "agent-chip";
            const face = document.createElement("span");
            face.className = "agent-chip-face";
            face.textContent = "🤖";
            const text = document.createElement("button");
            text.type = "button";
            text.className = "agent-chip-text";
            text.title = "Show everything the agent added or changed";
            text.addEventListener("click", () => {
                const ids = new Set(agentMarks.keys());
                shownRemote().forEach(r => r.marks.forEach((_, id) => ids.add(id)));
                const here = [...ids].filter(id => graph.hasNode(id));
                if (here.length) app.showOnGraph(here);
            });
            const x = document.createElement("button");
            x.type = "button";
            x.className = "agent-chip-clear";
            x.textContent = "✕";
            x.title = "Clear the agent's marks (the edits stay)";
            x.addEventListener("click", () => {
                agentMarks.clear(); agentRemoved = 0; agentCursor = null;
                // The marks of someone else's agent are hidden here until it does something more.
                remote.forEach(r => { r.hidden = true; });
                publishAgent();
                agentChipUpdate();
                redraw();
            });
            agentChip.append(face, text, x);
            container.appendChild(agentChip);
        }
        agentChip.hidden = false;
        const added = [...agentMarks.values()].filter(k => k === "added").length;
        const parts = [];
        if (mine) { const c = counts(added, n - added, agentRemoved); parts.push(`Agent · ${c || "looking"}`); }
        others.forEach(r => { const c = counts(r.tot[0], r.tot[1], r.tot[2]); parts.push(`Agent (via ${r.via}) · ${c || "looking"}`); });
        agentChip.classList.toggle("working", live(agentCursor) || others.some(live));
        agentChip.querySelector(".agent-chip-text").textContent = parts.join("  |  ");
    }

    // ── In a room: tell the others, and show theirs ──

    let sendTimer = null;
    let serial = Date.now() % 1000000;

    /** What the others get: null when there is nothing to show. */
    function agentState() {
        const cur = live(agentCursor) && graph.hasNode(agentCursor.id) ? agentCursor.id : null;
        if (!agentMarks.size && !agentRemoved && !cur) return null;
        const latest = [...agentMarks].slice(-SENT_MARKS);
        const added = [...agentMarks.values()].filter(k => k === "added").length;
        serial += 1;
        return { n: serial, cur, add: latest.filter(m => m[1] === "added").map(m => m[0]), chg: latest.filter(m => m[1] !== "added").map(m => m[0]), tot: [added, agentMarks.size - added, agentRemoved] };
    }

    /** Send it soon: one update for everything the agent did in a fifth of a second. */
    function publishAgent() {
        if (!core.shared || !core.shared.setAgent || sendTimer) return;
        sendTimer = setTimeout(() => { sendTimer = null; if (core.shared && core.shared.setAgent) core.shared.setAgent(agentState()); }, 200);
    }

    /** What someone's presence says about their agent, checked; null when it says nothing usable. */
    function cleanAgent(raw) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.n !== "number" || !Number.isFinite(raw.n)) return null;
        const ids = list => (Array.isArray(list) ? list.slice(0, SENT_MARKS).filter(id => typeof id === "string" && id && id.length <= 2000) : []);
        const add = ids(raw.add);
        const chg = ids(raw.chg).filter(id => !add.includes(id)).slice(0, SENT_MARKS - add.length);
        const count = (v, least) => Math.max(least, typeof v === "number" && Number.isFinite(v) ? Math.min(1000000, Math.floor(v)) : 0);
        const tot = Array.isArray(raw.tot) ? raw.tot : [];
        return { n: raw.n, cur: typeof raw.cur === "string" && raw.cur && raw.cur.length <= 2000 ? raw.cur : null, add, chg, tot: [count(tot[0], add.length), count(tot[1], chg.length), count(tot[2], 0)] };
    }

    /** Someone's agent did something (or someone came or left): take what their presence says now. */
    function remoteChanged() {
        const seen = new Set();
        const list = core.shared && core.shared.agents ? core.shared.agents() : [];
        let wait = 0;
        list.slice(0, 50).forEach(o => {
            const a = cleanAgent(o.agent);
            if (!a) return;
            seen.add(o.key);
            const via = String(o.name || "someone").slice(0, 40);
            const old = remote.get(o.key);
            if (old && old.n === a.n) { old.via = via; return; }
            const marks = new Map();
            a.add.forEach(id => marks.set(id, "added"));
            a.chg.forEach(id => marks.set(id, "changed"));
            // A ring pulses on what is new since the last time, as it does where the agent runs.
            const fresh = [...marks.keys()].filter(id => !old || !old.marks.has(id));
            fresh.forEach(id => pulse(id, AGENT_COLOR));
            // The cursor stays as long as it does there, by this browser's clock.
            const moved = a.cur && (!old || old.cur !== a.cur || !live(old));
            // Marks that were cleared here (✕) stay away until that agent does something more.
            const hidden = Boolean(old && old.hidden && !fresh.length && !moved && old.tot.join() === a.tot.join());
            remote.set(o.key, { n: a.n, via, marks, tot: a.tot, cur: a.cur, until: !a.cur ? 0 : moved ? Date.now() + SHOWN : old.until, hidden });
            if (a.cur) wait = SHOWN + 100;
        });
        remote.forEach((_, key) => { if (!seen.has(key)) remote.delete(key); });
        if (wait) { clearTimeout(remoteTimer); remoteTimer = setTimeout(() => { agentChipUpdate(); redraw(); }, wait); }
        agentChipUpdate();
        redraw();
    }

    /** A room was joined or left: my agent's marks go to the others, theirs come here. */
    function sharedSet() {
        if (!core.shared) remote.clear();
        if (core.shared && (agentMarks.size || agentRemoved)) publishAgent();
        remoteChanged();
    }

    /** The agent touched these nodes (after one of its calls). */
    function agentTouched(changes) {
        const added = (changes && changes.added) || [];
        const changed = (changes && changes.changed) || [];
        added.forEach(id => agentMarks.set(id, "added"));
        changed.forEach(id => { if (!agentMarks.has(id)) agentMarks.set(id, "changed"); });
        ((changes && changes.removed) || []).forEach(id => { if (agentMarks.delete(id)) return; agentRemoved += 1; });
        const at = added.concat(changed).find(id => graph.hasNode(id));
        if (at) agentAt(at);
        added.concat(changed).slice(0, 40).forEach(id => pulse(id, AGENT_COLOR));
        publishAgent();
        agentChipUpdate();
        redraw();
    }

    /** The agent is at this node now: its cursor goes there for a few seconds. */
    function agentAt(id) {
        if (!graph.hasNode(id)) return;
        agentCursor = { id, until: Date.now() + SHOWN };
        clearTimeout(agentTimer);
        // When its time is over the cursor goes, here and (one more update) for the others.
        agentTimer = setTimeout(() => { publishAgent(); agentChipUpdate(); redraw(); }, SHOWN + 100);
        publishAgent();
        agentChipUpdate();
        redraw();
    }

    function drawRings(marks) {
        marks.forEach((kind, id) => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            if (a.hidden) return;
            const p = toView(a.x, a.y);
            ctx.setLineDash(kind === "added" ? [] : [4, 4]);
            ctx.globalAlpha = 0.85;
            ctx.beginPath();
            ctx.arc(p.x, p.y, nodeRadius(id) + 5, 0, Math.PI * 2);
            ctx.stroke();
        });
    }

    /** A pointer like the other people's, in the agent's colour, at a node. */
    function drawCursor(id, name) {
        if (!graph.hasNode(id)) return;
        const a = graph.getNodeAttributes(id);
        if (a.hidden) return;
        const p = toView(a.x, a.y);
        const r = nodeRadius(id);
        const x = p.x + r * 0.7; const y = p.y + r * 0.7;
        ctx.fillStyle = AGENT_COLOR;
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + 4, y + 15);
        ctx.lineTo(x + 7.5, y + 9.5);
        ctx.lineTo(x + 14, y + 9);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        core.pen.nameTag(name, x + 8, y + 32, AGENT_COLOR);
    }

    function drawAgent() {
        const others = shownRemote();
        if (!agentMarks.size && !agentCursor && !others.length) return;
        ctx.save();
        ctx.strokeStyle = AGENT_COLOR;
        ctx.lineWidth = 2;
        drawRings(agentMarks);
        others.forEach(r => drawRings(r.marks));
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (live(agentCursor)) drawCursor(agentCursor.id, "🤖 Agent");
        others.forEach(r => { if (live(r) && r.cur) drawCursor(r.cur, `🤖 Agent (via ${r.via})`); });
        ctx.restore();
    }

    /** The agents of the other people in the room, as they are shown here. */
    function othersSeen() {
        return shownRemote().map(r => ({ via: r.via, marks: Object.fromEntries(r.marks), added: r.tot[0], changed: r.tot[1], removed: r.tot[2], at: live(r) ? r.cur : null }));
    }

    return { agentTouched, agentAt, drawAgent, remoteChanged, sharedSet, others: othersSeen, marks: () => Object.fromEntries(agentMarks) };
}

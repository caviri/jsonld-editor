/* ==============================================
   JSON-LD Graph Visualization — Canvas: the agent on the graph
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).
*/

function createCanvasAgent(core) {
    const { app, graph, container, ctx, toView, nodeRadius, pulse, redraw } = core;

    // ── The agent as one more person on the graph: a cursor with its name where it works,
    //    a ring on what it added or changed, and a chip that counts its contributions ──

    const AGENT_COLOR = "#7c3aed";
    const agentMarks = new Map();          // node id → "added" | "changed"
    let agentCursor = null;                // { id, until }
    let agentRemoved = 0;
    let agentChip = null;
    let agentTimer = null;

    function agentChipUpdate() {
        const n = agentMarks.size;
        if (!n && !agentRemoved && !agentCursor) { if (agentChip) agentChip.hidden = true; return; }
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
            text.addEventListener("click", () => { const ids = [...agentMarks.keys()].filter(id => graph.hasNode(id)); if (ids.length) app.showOnGraph(ids); });
            const x = document.createElement("button");
            x.type = "button";
            x.className = "agent-chip-clear";
            x.textContent = "✕";
            x.title = "Clear the agent's marks (the edits stay)";
            x.addEventListener("click", () => { agentMarks.clear(); agentRemoved = 0; agentCursor = null; agentChipUpdate(); redraw(); });
            agentChip.append(face, text, x);
            container.appendChild(agentChip);
        }
        agentChip.hidden = false;
        const added = [...agentMarks.values()].filter(k => k === "added").length;
        const parts = [];
        if (added) parts.push(`${added} added`);
        if (n - added) parts.push(`${n - added} changed`);
        if (agentRemoved) parts.push(`${agentRemoved} removed`);
        agentChip.classList.toggle("working", Boolean(agentCursor && agentCursor.until > Date.now()));
        agentChip.querySelector(".agent-chip-text").textContent = `Agent${parts.length ? ` · ${parts.join(", ")}` : " · looking"}`;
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
        agentChipUpdate();
        redraw();
    }

    /** The agent is at this node now: its cursor goes there for a few seconds. */
    function agentAt(id) {
        if (!graph.hasNode(id)) return;
        agentCursor = { id, until: Date.now() + 6000 };
        clearTimeout(agentTimer);
        agentTimer = setTimeout(() => { agentChipUpdate(); redraw(); }, 6100);
        agentChipUpdate();
        redraw();
    }

    function drawAgent() {
        if (!agentMarks.size && !agentCursor) return;
        ctx.save();
        ctx.strokeStyle = AGENT_COLOR;
        ctx.lineWidth = 2;
        agentMarks.forEach((kind, id) => {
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
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (agentCursor && agentCursor.until > Date.now() && graph.hasNode(agentCursor.id)) {
            const a = graph.getNodeAttributes(agentCursor.id);
            const p = toView(a.x, a.y);
            const r = nodeRadius(agentCursor.id);
            const x = p.x + r * 0.7; const y = p.y + r * 0.7;
            // A pointer like the other people's, in the agent's colour.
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
            core.pen.nameTag("🤖 Agent", x + 8, y + 32, AGENT_COLOR);
        }
        ctx.restore();
    }

    return { agentTouched, agentAt, drawAgent, marks: () => Object.fromEntries(agentMarks) };
}

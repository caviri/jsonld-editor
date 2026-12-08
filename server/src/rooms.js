// Shared documents in memory: one Y.Doc per document, synced with every
// connected browser over the y-websocket protocol, saved to disk shortly after
// each change, and audited: every change is written to history.jsonl under the
// signed-in name of the connection that sent it.
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { randomBytes } from "node:crypto";
import { createModel, decompose, labelOfEntry, ROOT } from "../../collab/model.js";

const M = createModel(Y);
const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;
const MSG_NOTICE = 100; // server → browser: a small JSON notice (an invitation to another room)
const SAVE_DELAY = 1500;
const UNLOAD_DELAY = 60000;
const AUDIT_HOLD = 600; // ms an unlogged change waits for the log entry that may follow it
const SERVER_ORIGIN = { server: true };

export { M as model };

function versionId(label) {
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase();
    const slug = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    return `${stamp}${slug ? `-${slug}` : ""}-${randomBytes(2).toString("hex")}`;
}

function countNodes(json) {
    if (Array.isArray(json)) return json.length;
    if (json && Array.isArray(json["@graph"])) return json["@graph"].length;
    return json && typeof json === "object" ? 1 : 0;
}

class Room {
    constructor(id, ctx) {
        this.id = id;
        this.ctx = ctx;
        this.doc = new Y.Doc({ gc: true });
        this.awareness = new awarenessProtocol.Awareness(this.doc);
        this.awareness.setLocalState(null);
        this.conns = new Map(); // ws -> { user, clientIds: Set }
        this.meta = null;
        this.saveTimer = null;
        this.unloadTimer = null;
        this.dirty = false;
        this.changesSinceVersion = 0;
        this.lastVersionAt = Date.now();
        this.pendingAudit = new Map(); // transaction -> collected info
        this.heldAudit = new Map();    // conn -> { line, timer }: an unlogged change, held briefly
        this.closed = false;
    }

    async load() {
        const { storage } = this.ctx;
        this.meta = await storage.readMeta(this.id);
        const state = await storage.readState(this.id);
        if (state) Y.applyUpdate(this.doc, state, SERVER_ORIGIN);
        else {
            // Recover from the readable copy (e.g. state.bin lost).
            const text = await storage.readDocument(this.id);
            if (text) {
                try { M.seed(this.doc, JSON.parse(text), { title: this.meta && this.meta.title, origin: SERVER_ORIGIN }); } catch (_) { /* leave empty */ }
            }
        }
        this.lastVersionAt = this.meta && this.meta.lastVersionAt ? Date.parse(this.meta.lastVersionAt) : Date.now();
        this.wire();
        return this;
    }

    wire() {
        const p = M.parts(this.doc);
        this.doc.on("update", (update, origin) => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, MSG_SYNC);
            syncProtocol.writeUpdate(enc, update);
            const msg = encoding.toUint8Array(enc);
            this.conns.forEach((_, ws) => { if (ws !== origin) this.send(ws, msg); });
            this.scheduleSave();
        });

        p.log.observe(event => {
            const origin = event.transaction.origin;
            const conn = this.conns.get(origin);
            if (!conn) return;
            const rec = this.auditFor(event.transaction, conn);
            event.changes.added.forEach(item => item.content.getContent().forEach(e => { if (e && typeof e === "object") rec.entries.push(e); }));
        });

        this.doc.on("afterTransaction", tr => {
            const conn = this.conns.get(tr.origin);
            if (!conn) return;
            const touched = M.touchedKeys(this.doc, tr);
            const rec = this.auditFor(tr, conn);
            if (!touched.keys.length && !touched.context) { this.flushAudit(tr); return; }
            rec.touched = touched;
            this.changesSinceVersion += 1;
            this.flushAudit(tr);
        });

        this.awareness.on("update", ({ added, updated, removed }, origin) => {
            const changed = added.concat(updated, removed);
            const conn = this.conns.get(origin);
            if (conn) {
                added.forEach(id => conn.clientIds.add(id));
                removed.forEach(id => conn.clientIds.delete(id));
            }
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, MSG_AWARENESS);
            encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
            const msg = encoding.toUint8Array(enc);
            this.conns.forEach((_, ws) => this.send(ws, msg));
        });
    }

    auditFor(tr, conn) {
        let rec = this.pendingAudit.get(tr);
        if (!rec) { rec = { conn, entries: [], touched: null }; this.pendingAudit.set(tr, rec); }
        return rec;
    }

    /** Write what this transaction changed to history.jsonl, under the connection's name. */
    flushAudit(tr) {
        const rec = this.pendingAudit.get(tr);
        this.pendingAudit.delete(tr);
        if (!rec) return;
        const at = new Date().toISOString();
        const signed = { id: rec.conn.user.id, name: rec.conn.user.name };
        const lines = rec.entries.map(e => {
            const line = Object.assign({}, e, { server: { at, user: signed } });
            if (!e.user || e.user.name !== signed.name) line.user = Object.assign({}, e.user || {}, { name: signed.name, id: signed.id, claimed: e.user ? e.user.name : undefined });
            return line;
        });
        const held = this.heldAudit.get(rec.conn);
        if (held) { this.heldAudit.delete(rec.conn); clearTimeout(held.timer); }
        if (!lines.length && rec.touched && (rec.touched.keys.length || rec.touched.context)) {
            // A change without a log entry: still recorded, from what it touched.
            const entries = M.parts(this.doc).entries;
            const line = {
                id: randomBytes(6).toString("hex"),
                at,
                user: Object.assign({ color: rec.conn.user.color }, signed),
                via: "unlogged",
                what: "Change without a log entry",
                nodes: rec.touched.keys.slice(0, 60).map(key => {
                    const m = entries.get(key);
                    return { key, id: labelOfEntry(key, m ? M.readEntry(m) : null), op: m ? "~" : "-" };
                }),
                context: rec.touched.context ? [{ key: "@context", op: "~" }] : [],
                server: { at, user: signed },
            };
            if (held) this.writeAudit([held.line]);
            // Hold it a moment: an undo or redo sends its log entry right after the change.
            const h = { line, timer: setTimeout(() => { if (this.heldAudit.get(rec.conn) === h) { this.heldAudit.delete(rec.conn); this.writeAudit([line]); } }, AUDIT_HOLD) };
            h.timer.unref();
            this.heldAudit.set(rec.conn, h);
            return;
        }
        if (held && !coversLine(lines, held.line)) lines.unshift(held.line);
        this.writeAudit(lines);
    }

    writeAudit(lines) {
        if (!lines.length) return;
        lines.forEach(l => this.ctx.onActivity(this, l));
        this.ctx.storage.appendHistory(this.id, lines).catch(err => console.error(`[room ${this.id}] history: ${err.message}`));
    }

    flushHeld(conn) {
        const list = conn ? [conn] : [...this.heldAudit.keys()];
        list.forEach(c => {
            const h = this.heldAudit.get(c);
            if (!h) return;
            this.heldAudit.delete(c);
            clearTimeout(h.timer);
            this.writeAudit([h.line]);
        });
    }

    send(ws, msg) {
        if (ws.readyState !== 1) return;
        try { ws.send(msg); } catch (_) { this.leave(ws); }
    }

    join(ws, user) {
        clearTimeout(this.unloadTimer);
        this.conns.set(ws, { user, clientIds: new Set(), joinedAt: Date.now() });
        ws.on("message", data => this.onMessage(ws, data));
        ws.on("close", () => this.leave(ws));
        ws.on("error", () => this.leave(ws));
        // Sync step 1, and the current presence.
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_SYNC);
        syncProtocol.writeSyncStep1(enc, this.doc);
        this.send(ws, encoding.toUint8Array(enc));
        const states = this.awareness.getStates();
        if (states.size) {
            const a = encoding.createEncoder();
            encoding.writeVarUint(a, MSG_AWARENESS);
            encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...states.keys()]));
            this.send(ws, encoding.toUint8Array(a));
        }
    }

    onMessage(ws, data) {
        try {
            const decoder = decoding.createDecoder(new Uint8Array(data));
            const enc = encoding.createEncoder();
            const type = decoding.readVarUint(decoder);
            if (type === MSG_SYNC) {
                const conn = this.conns.get(ws);
                if (!conn) return; // not (or no longer) in this room
                encoding.writeVarUint(enc, MSG_SYNC);
                if (conn.user.role === "read") {
                    // "Can only look": this connection may ask for the room's state (sync step 1,
                    // answered with step 2) and nothing more. What would change the document —
                    // sync step 2 and update, the two messages that carry Yjs updates — is not
                    // applied, so it reaches neither the room nor the others. That covers the
                    // whole Y.Doc: the JSON-LD, its log, and the shared canvas.
                    const sub = decoding.readVarUint(decoder);
                    if (sub !== syncProtocol.messageYjsSyncStep1) {
                        // Step 2 is every client's answer to the server's step 1; an update is an
                        // edit, which the editor's page does not send for someone who can only look.
                        if (sub === syncProtocol.messageYjsUpdate) {
                            if (!conn.dropped) console.warn(`[room ${this.id}] ${conn.user.name} can only look: edits from this connection are dropped`);
                            conn.dropped = (conn.dropped || 0) + 1;
                        }
                        return;
                    }
                    syncProtocol.readSyncStep1(decoder, enc, this.doc);
                } else syncProtocol.readSyncMessage(decoder, enc, this.doc, ws);
                if (encoding.length(enc) > 1) this.send(ws, encoding.toUint8Array(enc));
            } else if (type === MSG_AWARENESS) {
                const update = decoding.readVarUint8Array(decoder);
                // Presence is not the document: someone who can only look still shows their name,
                // selection and mouse. But only their own: not a word about anyone else's.
                const conn = this.conns.get(ws);
                if (conn && conn.user.role === "read" && !this.ownPresenceOnly(ws, update)) return;
                awarenessProtocol.applyAwarenessUpdate(this.awareness, update, ws);
            } else if (type === MSG_QUERY_AWARENESS) {
                encoding.writeVarUint(enc, MSG_AWARENESS);
                encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [...this.awareness.getStates().keys()]));
                this.send(ws, encoding.toUint8Array(enc));
            }
        } catch (err) {
            console.error(`[room ${this.id}] bad message from ${this.conns.get(ws)?.user.name}: ${err.message}`);
        }
    }

    /** Does this awareness update speak only of clients that no other connection has? */
    ownPresenceOnly(ws, update) {
        const d = decoding.createDecoder(update);
        const n = decoding.readVarUint(d);
        for (let i = 0; i < n; i++) {
            const clientId = decoding.readVarUint(d);
            decoding.readVarUint(d);   // clock
            decoding.readVarString(d); // state
            for (const [other, c] of this.conns) if (other !== ws && c.clientIds.has(clientId)) return false;
        }
        return true;
    }

    leave(ws) {
        const conn = this.conns.get(ws);
        if (!conn) return;
        this.conns.delete(ws);
        this.flushHeld(conn);
        if (conn.clientIds.size) awarenessProtocol.removeAwarenessStates(this.awareness, [...conn.clientIds], null);
        try { ws.close(); } catch (_) { /* closed */ }
        if (!this.conns.size && !this.closed) {
            clearTimeout(this.unloadTimer);
            this.unloadTimer = setTimeout(() => this.ctx.unload(this), UNLOAD_DELAY);
            this.unloadTimer.unref();
        }
    }

    scheduleSave() {
        if (this.closed) return;
        this.dirty = true;
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => { this.save().catch(err => console.error(`[room ${this.id}] save: ${err.message}`)); }, SAVE_DELAY);
    }

    compactLog() {
        const p = M.parts(this.doc);
        const keep = this.ctx.config.logKeep;
        if (p.log.length > keep + Math.max(50, keep / 4)) {
            // Older entries stay in history.jsonl; the live log keeps the latest.
            this.doc.transact(() => p.log.delete(0, p.log.length - keep), SERVER_ORIGIN);
        }
    }

    online() {
        const seen = new Map();
        this.conns.forEach(c => { if (!seen.has(c.user.id)) seen.set(c.user.id, { id: c.user.id, name: c.user.name, color: c.user.color, guest: Boolean(c.user.scope), readOnly: c.user.role === "read" }); });
        return [...seen.values()];
    }

    /** Send a JSON notice to the connections of these people; returns the ids reached. */
    notify(userIds, payload, allow = () => true) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MSG_NOTICE);
        encoding.writeVarUint8Array(enc, new Uint8Array(Buffer.from(JSON.stringify(payload), "utf8")));
        const msg = encoding.toUint8Array(enc);
        const reached = new Set();
        this.conns.forEach((c, ws) => {
            if (!userIds.includes(c.user.id) || !allow(c.user) || ws.readyState !== 1) return;
            this.send(ws, msg);
            reached.add(c.user.id);
        });
        return [...reached];
    }

    async save() {
        clearTimeout(this.saveTimer);
        if (!this.dirty) return;
        this.dirty = false;
        this.compactLog();
        const { storage } = this.ctx;
        const json = M.toJson(this.doc);
        const p = M.parts(this.doc);
        const last = p.log.length ? p.log.get(p.log.length - 1) : null;
        const state = Y.encodeStateAsUpdate(this.doc);
        const text = JSON.stringify(json, null, 2) + "\n";
        this.meta = Object.assign({}, this.meta || { id: this.id, createdAt: new Date().toISOString() }, {
            title: p.info.get("title") || (this.meta && this.meta.title) || this.id,
            updatedAt: last ? last.at : new Date().toISOString(),
            updatedBy: last && last.user ? last.user.name : (this.meta && this.meta.updatedBy) || null,
            nodes: countNodes(json),
            bytes: text.length,
            stateBytes: state.length,
            lastVersionAt: new Date(this.lastVersionAt).toISOString(),
        });
        await storage.writeState(this.id, state);
        await storage.writeDocument(this.id, text);
        await storage.writeMeta(this.id, this.meta);
        if (state.length > this.ctx.config.maxDocBytes) console.warn(`[room ${this.id}] the shared state is ${(state.length / 1048576).toFixed(1)} MB (MAX_DOC_MB is ${(this.ctx.config.maxDocBytes / 1048576).toFixed(1)}).`);
    }

    /** Save a version (the full JSON-LD) with a label. */
    async saveVersion({ label, note, user, auto = false }) {
        await this.save();
        const json = M.toJson(this.doc);
        const p = M.parts(this.doc);
        const version = {
            id: versionId(auto ? "auto" : label),
            label: auto ? "Automatic snapshot" : (String(label || "").trim().slice(0, 120) || "Version"),
            note: note ? String(note).slice(0, 2000) : undefined,
            auto,
            at: new Date().toISOString(),
            by: user ? { id: user.id, name: user.name, color: user.color } : { name: "server" },
            nodes: countNodes(json),
            logLength: p.log.length,
            contributors: [...new Set(p.log.toArray().slice(-500).map(e => e.user && e.user.name).filter(Boolean))].slice(-20),
            doc: json,
        };
        await this.ctx.storage.writeVersion(this.id, version);
        this.changesSinceVersion = 0;
        this.lastVersionAt = Date.now();
        if (auto) await this.pruneAutoVersions();
        this.ctx.onVersion(this, version);
        const copy = Object.assign({}, version);
        delete copy.doc;
        return copy;
    }

    async pruneAutoVersions() {
        const list = (await this.ctx.storage.listVersions(this.id)).filter(v => v.auto);
        const extra = list.slice(this.ctx.config.keepAutoVersions);
        for (const v of extra) await this.ctx.storage.deleteVersion(this.id, v.id);
    }

    async maybeAutoVersion() {
        const minutes = this.ctx.config.autoVersionMinutes;
        if (!minutes || !this.changesSinceVersion) return;
        if (Date.now() - this.lastVersionAt < minutes * 60000) return;
        await this.saveVersion({ auto: true });
    }

    async close() {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.unloadTimer);
        this.flushHeld();
        await this.save();
        clearTimeout(this.saveTimer);
        this.conns.forEach((_, ws) => { try { ws.close(1001, "server shutting down"); } catch (_) { /* ignore */ } });
        this.awareness.destroy();
        this.doc.destroy();
    }
}

/** Does a logged change describe everything an unlogged one touched? */
function coversLine(lines, held) {
    const keys = new Set();
    let context = false;
    lines.forEach(l => {
        (l.nodes || []).forEach(n => keys.add(n.key));
        if ((l.context || []).length) context = true;
    });
    return lines.length > 0 && held.nodes.every(n => keys.has(n.key)) && (!held.context.length || context);
}

export function createRooms(ctx) {
    const rooms = new Map();
    const loading = new Map();
    const full = Object.assign({}, ctx, {
        unload: async room => {
            if (room.conns.size) return;
            rooms.delete(room.id);
            await room.close().catch(err => console.error(`[room ${room.id}] close: ${err.message}`));
        },
        onActivity: ctx.onActivity || (() => {}),
        onVersion: ctx.onVersion || (() => {}),
    });

    async function get(id) {
        if (rooms.has(id)) return rooms.get(id);
        if (loading.has(id)) return loading.get(id);
        const promise = new Room(id, full).load().then(room => {
            rooms.set(id, room);
            loading.delete(id);
            return room;
        }, err => { loading.delete(id); throw err; });
        loading.set(id, promise);
        return promise;
    }

    /** Create a document on disk (and in memory) from JSON, a template or a Yjs state. */
    async function create(id, { title, json, state, user }) {
        const { storage } = ctx;
        const doc = new Y.Doc();
        if (state) Y.applyUpdate(doc, state);
        else M.seed(doc, json === undefined ? { "@context": {}, "@graph": [] } : json, { title, user, what: `Created “${title}”` });
        const p = M.parts(doc);
        if (title) doc.transact(() => p.info.set("title", title));
        const out = M.toJson(doc);
        const now = new Date().toISOString();
        const bytes = Y.encodeStateAsUpdate(doc);
        await storage.writeState(id, bytes);
        await storage.writeDocument(id, JSON.stringify(out, null, 2) + "\n");
        await storage.writeMeta(id, { id, title: title || p.info.get("title") || id, createdAt: now, createdBy: user ? user.name : null, updatedAt: now, updatedBy: user ? user.name : null, nodes: countNodes(out), stateBytes: bytes.length });
        if (user && !state) {
            const e = p.log.length ? p.log.get(p.log.length - 1) : null;
            if (e) await storage.appendHistory(id, [Object.assign({}, e, { server: { at: now, user: { id: user.id, name: user.name } } })]);
        }
        doc.destroy();
        return get(id);
    }

    async function remove(id) {
        const room = rooms.get(id);
        if (room) {
            room.conns.forEach((_, ws) => { try { ws.close(4404, "document deleted"); } catch (_) { /* ignore */ } });
            rooms.delete(id);
            room.dirty = false;
            await room.close();
        }
        return ctx.storage.trash(id);
    }

    async function flushAll() {
        for (const room of rooms.values()) await room.save();
    }

    async function tick() {
        for (const room of rooms.values()) {
            try { await room.maybeAutoVersion(); } catch (err) { console.error(`[room ${room.id}] auto version: ${err.message}`); }
        }
    }

    async function closeAll() {
        for (const room of rooms.values()) await room.close();
        rooms.clear();
    }

    return {
        get,
        create,
        remove,
        flushAll,
        closeAll,
        tick,
        loaded: id => rooms.get(id) || null,
        all: () => [...rooms.values()],
        decompose,
        ROOT,
    };
}

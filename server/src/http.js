// HTTP: the editor's static files, the collaboration API and the WebSocket
// endpoint (/ws/<document id>). Everything except the static files, the
// config and sign-in needs a token (Authorization: Bearer … or ?token=).
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { WebSocketServer } from "ws";
import { tokenFrom } from "./auth.js";
import { DOC_ID_RE, slugify } from "./storage.js";
import { model as M } from "./rooms.js";
import * as Y from "yjs";

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jsonld": "application/ld+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".ttl": "text/turtle; charset=utf-8",
};
// Only these parts of the repository are served.
const STATIC_ROOTS = ["css/", "js/", "data/", "widgets/", "collab/"];
const STATIC_FILES = new Set(["index.html", "LICENSE"]);
const COLLAB_META = '<meta name="jsonld-editor-collab" content="api/collab/config">';

export function createHttp({ config, auth, storage, rooms, hfSync, vendor, version, templates, isReady }) {
    const started = Date.now();

    function ipOf(req) {
        if (config.trustProxy) {
            const f = req.headers["x-forwarded-for"];
            if (f) return String(f).split(",")[0].trim();
        }
        return req.socket.remoteAddress || "?";
    }

    function headers(extra = {}) {
        return Object.assign({
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "same-origin",
            "Content-Security-Policy": `frame-ancestors ${config.allowFraming}`,
        }, extra);
    }

    function json(res, status, body) {
        const data = Buffer.from(JSON.stringify(body));
        res.writeHead(status, headers({ "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, "Cache-Control": "no-store" }));
        res.end(data);
    }

    const fail = (res, status, error) => json(res, status, { ok: false, error });

    // ── Other sites (the static editor with this server's address pasted in) ──
    // Sign-in is a bearer token, never a cookie, so another site cannot act for
    // a signed-in person: it has to know the password itself.

    function sameSite(req, origin) {
        try { return new URL(origin).host === req.headers.host; } catch (_) { return false; }
    }

    function originAllowed(req) {
        const origin = req.headers.origin;
        if (!origin) return true; // not a browser page on another site
        if (sameSite(req, origin)) return true;
        return config.allowOrigins.includes("*") || config.allowOrigins.includes(origin.replace(/\/+$/, ""));
    }

    function cors(req, res) {
        const origin = req.headers.origin;
        if (!origin || !originAllowed(req)) return;
        res.setHeader("Access-Control-Allow-Origin", config.allowOrigins.includes("*") ? "*" : origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        res.setHeader("Access-Control-Max-Age", "600");
    }

    function publicUrl(req) {
        if (config.publicUrl) return config.publicUrl.replace(/\/*$/, "/");
        const proto = config.trustProxy && req.headers["x-forwarded-proto"] ? String(req.headers["x-forwarded-proto"]).split(",")[0].trim() : "http";
        return `${proto}://${req.headers.host}/`;
    }

    /** SERVE_APP=false: this server is a relay only; say where the editor is. */
    function relayPage(req, res) {
        const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const me = publicUrl(req);
        let link = "";
        try { const u = new URL(config.editorUrl); u.searchParams.set("server", me); link = u.href; } catch (_) { /* no editor address */ }
        const html = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(config.title)} — collaboration server</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:36rem;margin:12vh auto;padding:0 1.2rem;color:#1e293b}code{background:#f1f5f9;padding:.15rem .4rem;border-radius:4px;word-break:break-all}a{color:#2563eb}</style></head>
<body><h1>${esc(config.title)}</h1><p>This is a collaboration server for the JSON-LD editor. The editor itself is not served here.</p>
${link ? `<p><a href="${esc(link)}">Open the editor connected to this server</a></p>` : ""}
<p>Or open the editor, choose <strong>👥 Together</strong> and paste this address:</p><p><code>${esc(me)}</code></p>
<p>${config.authEnabled ? "You are asked for the password next." : "This server has no password."}</p></body></html>`);
        res.writeHead(200, headers({ "Content-Type": MIME[".html"], "Content-Length": html.length, "Cache-Control": "no-store" }));
        res.end(req.method === "HEAD" ? undefined : html);
    }

    async function body(req, limit = config.maxDocBytes + 65536) {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
            size += c.length;
            if (size > limit) throw Object.assign(new Error("Request too large."), { status: 413 });
            chunks.push(c);
        }
        if (!size) return {};
        try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (_) { throw Object.assign(new Error("Invalid JSON body."), { status: 400 }); }
    }

    function userOf(req, url) {
        return auth.verify(tokenFrom(req, url));
    }

    async function docSummary(id) {
        const meta = await storage.readMeta(id);
        if (!meta) return null;
        const room = rooms.loaded(id);
        return Object.assign({}, meta, { online: room ? room.online() : [] });
    }

    async function listDocs(only) {
        const out = [];
        for (const id of storage.listDocIds()) {
            if (only && id !== only) continue;
            const s = await docSummary(id);
            if (s) out.push(s);
        }
        return out.sort((a, b) => ((a.updatedAt || "") < (b.updatedAt || "") ? 1 : -1));
    }

    function uniqueId(base) {
        let id = slugify(base);
        if (!DOC_ID_RE.test(id)) id = "document";
        let n = 2;
        let candidate = id;
        while (storage.exists(candidate)) candidate = `${id}-${n++}`.slice(0, 63);
        return candidate;
    }

    // ── Static files ──

    async function serveStatic(req, res, pathname) {
        let rel = decodeURIComponent(pathname).replace(/^\/+/, "");
        if (rel === "") rel = "index.html";
        if (!config.serveApp) return rel === "index.html" ? relayPage(req, res) : fail(res, 404, "Not found.");
        // The Yjs bundle: built here from the lockfile, so page and server use the same version
        // (collab/vendor/collab-deps.mjs in the repository is the same build, for static hosts).
        if (rel === "vendor/collab-deps.mjs" || rel === "collab/vendor/collab-deps.mjs") {
            const v = await vendor;
            if (!v) return fail(res, 503, "The collaboration bundle could not be built (see the server log).");
            if (req.headers["if-none-match"] === v.etag) { res.writeHead(304, headers({ ETag: v.etag })); return res.end(); }
            res.writeHead(200, headers({ "Content-Type": MIME[".mjs"], "Content-Length": v.body.length, ETag: v.etag, "Cache-Control": "no-cache" }));
            return res.end(req.method === "HEAD" ? undefined : v.body);
        }
        if (rel.includes("\0") || rel.split("/").some(seg => seg === ".." || seg.startsWith("."))) return fail(res, 404, "Not found.");
        if (!STATIC_FILES.has(rel) && !STATIC_ROOTS.some(r => rel.startsWith(r))) return fail(res, 404, "Not found.");
        if (rel.endsWith("package.json")) return fail(res, 404, "Not found.");
        const file = path.join(config.staticDir, ...rel.split("/"));
        if (!file.startsWith(config.staticDir)) return fail(res, 404, "Not found.");
        let st;
        try { st = await fsp.stat(file); } catch (_) { return fail(res, 404, "Not found."); }
        if (!st.isFile()) return fail(res, 404, "Not found.");
        const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${rel === "index.html" ? "-c" : ""}"`;
        if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers({ ETag: etag })); return res.end(); }
        if (rel === "index.html") {
            // Tell js/collab-boot.js that this page has a collaboration server (static hosts never probe).
            const html = Buffer.from((await fsp.readFile(file, "utf8")).replace(/<head>/i, `<head>
    ${COLLAB_META}`));
            res.writeHead(200, headers({ "Content-Type": MIME[".html"], "Content-Length": html.length, ETag: etag, "Cache-Control": "no-cache" }));
            return res.end(req.method === "HEAD" ? undefined : html);
        }
        res.writeHead(200, headers({
            "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
            "Content-Length": st.size,
            ETag: etag,
            "Cache-Control": "no-cache",
        }));
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file).pipe(res);
    }

    // ── API ──

    async function api(req, res, url) {
        const parts = url.pathname.split("/").filter(Boolean); // ["api", …]
        const method = req.method;

        if (parts[1] === "collab" && parts[2] === "config" && method === "GET") {
            return json(res, 200, {
                collab: true,
                version,
                title: config.title,
                auth: config.authEnabled,
                defaultDoc: config.defaultDoc || null,
                hf: hfSync ? { repo: config.hf.repo, url: hfSync.status().url, nodeFiles: config.hf.nodeFiles, minutes: config.hf.minutes } : null,
                autoVersionMinutes: config.autoVersionMinutes,
                space: config.spaceId || null,
            });
        }
        if (parts[1] === "status" && method === "GET") {
            return json(res, 200, { ok: true, version, ready: isReady(), uptime: Math.round((Date.now() - started) / 1000) });
        }
        if (parts[1] === "login" && method === "POST") {
            const b = await body(req, 8192);
            const r = auth.login(b, ipOf(req));
            if (r.error) return fail(res, r.status, r.error);
            return json(res, 200, { ok: true, token: r.token, user: r.user });
        }

        const user = userOf(req, url);
        if (!user) return fail(res, 401, "Sign in first.");
        if (!isReady()) return fail(res, 503, "The server is still restoring documents. Try again in a moment.");

        if (parts[1] === "me" && method === "GET") return json(res, 200, { ok: true, user });

        // A guest (signed in with a guest link) reads and edits one room, and nothing else.
        if (user.scope) {
            const inRoom = parts[1] === "docs" && parts[2] === user.scope;
            const allowed = (parts[1] === "docs" && parts.length === 2 && method === "GET")
                || (inRoom && method === "GET")
                || (inRoom && method === "POST" && (parts[3] === "versions" || parts[3] === "invite") && parts.length === 4);
            if (!allowed) return fail(res, 403, "You joined with a guest link: it gives access to one room only.");
        }

        if (parts[1] === "sync" && method === "GET") {
            return json(res, 200, { ok: true, hf: hfSync ? hfSync.status() : null, rooms: rooms.all().map(r => ({ id: r.id, online: r.online().length })) });
        }
        if (parts[1] === "sync" && method === "POST") {
            if (!hfSync) return fail(res, 400, "Hugging Face sync is not configured (HF_TOKEN and HF_DATASET).");
            try {
                const url2 = await hfSync.commit();
                return json(res, 200, { ok: true, commit: url2, hf: hfSync.status() });
            } catch (err) {
                return fail(res, 502, `Commit failed: ${err.message}`);
            }
        }

        if (parts[1] !== "docs") return fail(res, 404, "Unknown API.");

        // /api/docs
        if (parts.length === 2) {
            if (method === "GET") return json(res, 200, { ok: true, docs: await listDocs(user.scope), templates: Object.entries(templates).map(([k, t]) => ({ id: k, title: t.title, description: t.description })) });
            if (method === "POST") {
                const b = await body(req);
                const title = String(b.title || "").trim().slice(0, 120);
                if (!title) return fail(res, 400, "Give the document a name.");
                if (storage.listDocIds().length >= config.maxDocs) return fail(res, 409, `This server keeps at most ${config.maxDocs} documents (MAX_DOCS).`);
                let id;
                if (b.id) {
                    if (!DOC_ID_RE.test(b.id)) return fail(res, 400, "Invalid document id.");
                    if (storage.exists(b.id)) return fail(res, 409, "A document with that id already exists.");
                    id = b.id;
                } else id = uniqueId(title);
                let jsonDoc;
                let state = null;
                if (b.state) {
                    try { state = new Uint8Array(Buffer.from(String(b.state), "base64")); const probe = new Y.Doc(); Y.applyUpdate(probe, state); probe.destroy(); } catch (_) { return fail(res, 400, "The document state could not be read."); }
                } else if (b.content !== undefined) {
                    try { jsonDoc = typeof b.content === "string" ? JSON.parse(b.content) : b.content; } catch (err) { return fail(res, 400, `The content is not valid JSON: ${err.message}`); }
                } else {
                    const t = templates[b.template || "empty"] || templates.empty;
                    jsonDoc = JSON.parse(JSON.stringify(t.doc));
                }
                await rooms.create(id, { title, json: jsonDoc, state, user });
                if (hfSync) hfSync.noteActivity(id, user.name, title);
                return json(res, 201, { ok: true, doc: await docSummary(id) });
            }
            return fail(res, 405, "Method not allowed.");
        }

        const id = parts[2];
        if (!DOC_ID_RE.test(id) || !storage.exists(id)) return fail(res, 404, "No such document.");

        if (parts.length === 3) {
            if (method === "GET") return json(res, 200, { ok: true, doc: await docSummary(id) });
            if (method === "PATCH") {
                const b = await body(req, 8192);
                const title = String(b.title || "").trim().slice(0, 120);
                if (!title) return fail(res, 400, "Give the document a name.");
                const room = await rooms.get(id);
                room.doc.transact(() => M.parts(room.doc).info.set("title", title));
                room.meta = Object.assign({}, room.meta, { title });
                await room.save();
                await storage.writeMeta(id, room.meta);
                if (hfSync) hfSync.noteActivity(id, user.name, title);
                return json(res, 200, { ok: true, doc: await docSummary(id) });
            }
            if (method === "DELETE") {
                const where = await rooms.remove(id);
                console.log(`[docs] ${user.name} deleted ${id} (kept in ${where})`);
                if (hfSync) hfSync.noteActivity(id, user.name);
                return json(res, 200, { ok: true });
            }
            return fail(res, 405, "Method not allowed.");
        }

        const sub = parts[3];
        // A guest link: no password, this room only, until it expires.
        if (sub === "invites" && parts.length === 4 && method === "POST") {
            if (!config.authEnabled) return fail(res, 400, "This server has no password: the plain link is enough.");
            const b = await body(req, 8192);
            const inv = auth.createInvite({ doc: id, hours: b.hours, by: user.name });
            console.log(`[invite] ${user.name} made a guest link for ${id}, valid until ${new Date(inv.exp).toISOString()}`);
            return json(res, 201, { ok: true, invite: inv.token, expiresAt: new Date(inv.exp).toISOString() });
        }
        // Ask people who are online in other rooms to come to this one.
        if (sub === "invite" && parts.length === 4 && method === "POST") {
            const b = await body(req, 16384);
            const to = (Array.isArray(b.to) ? b.to : []).map(String).filter(x => x && x !== user.id).slice(0, 50);
            if (!to.length) return fail(res, 400, "Choose who to invite.");
            const meta = await storage.readMeta(id);
            const notice = { type: "invite", doc: { id, title: (meta && meta.title) || id }, from: { name: user.name, color: user.color }, at: new Date().toISOString() };
            const reached = new Set();
            // Guests of another room cannot come: they are not asked.
            rooms.all().forEach(r => { if (r.id !== id) r.notify(to, notice, u => !u.scope || u.scope === id).forEach(x => reached.add(x)); });
            return json(res, 200, { ok: true, sent: reached.size });
        }
        if (sub === "jsonld" && method === "GET") {
            const room = rooms.loaded(id);
            const text = room ? JSON.stringify(M.toJson(room.doc), null, 2) + "\n" : await storage.readDocument(id);
            const data = Buffer.from(text || "null\n");
            res.writeHead(200, headers({ "Content-Type": MIME[".jsonld"], "Content-Length": data.length, "Content-Disposition": `attachment; filename="${id}.jsonld"`, "Cache-Control": "no-store" }));
            return res.end(data);
        }
        if (sub === "history" && method === "GET") {
            const r = await storage.readHistory(id, {
                limit: Number(url.searchParams.get("limit")) || 200,
                before: url.searchParams.get("before"),
                node: url.searchParams.get("node"),
                user: url.searchParams.get("user"),
            });
            return json(res, 200, Object.assign({ ok: true }, r));
        }
        if (sub === "versions") {
            if (parts.length === 4 && method === "GET") return json(res, 200, { ok: true, versions: await storage.listVersions(id) });
            if (parts.length === 4 && method === "POST") {
                const b = await body(req, 16384);
                const room = await rooms.get(id);
                const v = await room.saveVersion({ label: b.label, note: b.note, user });
                if (hfSync) {
                    hfSync.noteActivity(id, user.name);
                    hfSync.commit(`Version “${v.label}” of ${room.meta ? room.meta.title : id} by ${user.name}`).catch(() => {});
                }
                return json(res, 201, { ok: true, version: v });
            }
            if (parts.length === 5 && method === "GET") {
                const v = await storage.readVersion(id, parts[4]);
                return v ? json(res, 200, { ok: true, version: v }) : fail(res, 404, "No such version.");
            }
        }
        return fail(res, 404, "Unknown API.");
    }

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, "http://localhost");
        try {
            if (url.pathname.startsWith("/api/")) {
                if (!originAllowed(req)) return fail(res, 403, "This site may not use this server (ALLOW_ORIGINS).");
                cors(req, res);
                if (req.method === "OPTIONS") { res.writeHead(204, headers({ "Content-Length": 0 })); return res.end(); }
                return await api(req, res, url);
            }
            if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "Method not allowed.");
            return await serveStatic(req, res, url.pathname);
        } catch (err) {
            if (!res.headersSent) fail(res, err.status || 500, err.status ? err.message : "Server error.");
            if (!err.status) console.error(`[http] ${req.method} ${url.pathname}: ${err.stack || err.message}`);
        }
    });

    // ── WebSocket: /ws/<document id>?token=… ──
    const wss = new WebSocketServer({ noServer: true, maxPayload: config.maxDocBytes + 1024 * 1024 });
    server.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url, "http://localhost");
        const m = /^\/ws\/([a-z0-9][a-z0-9-]{0,62})$/.exec(url.pathname);
        if (!m || !originAllowed(req)) { socket.destroy(); return; }
        wss.handleUpgrade(req, socket, head, async ws => {
            // The client speaks first: keep its messages until the room is ready.
            const early = [];
            const queue = data => early.push(data);
            ws.on("message", queue);
            const user = userOf(req, url);
            // 44xx codes tell the client not to retry.
            if (!user) { ws.close(4401, "unauthorized"); return; }
            if (!isReady()) { ws.close(1013, "restoring"); return; }
            const id = m[1];
            if (user.scope && user.scope !== id) { ws.close(4403, "guest link for another room"); return; }
            if (!storage.exists(id)) { ws.close(4404, "no such document"); return; }
            try {
                const room = await rooms.get(id);
                if (room.conns.size >= config.maxUsersPerDoc) { ws.close(4429, "too many people in this document"); return; }
                ws.isAlive = true;
                ws.on("pong", () => { ws.isAlive = true; });
                room.join(ws, user);
                ws.off("message", queue);
                early.forEach(data => room.onMessage(ws, data));
            } catch (err) {
                console.error(`[ws] ${id}: ${err.message}`);
                ws.close(1011, "server error");
            }
        });
    });
    const ping = setInterval(() => {
        wss.clients.forEach(ws => {
            if (!ws.isAlive) { ws.terminate(); return; }
            ws.isAlive = false;
            try { ws.ping(); } catch (_) { /* closed */ }
        });
    }, 30000);
    ping.unref();
    server.on("close", () => clearInterval(ping));

    return { server, wss };
}

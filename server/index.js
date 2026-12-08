#!/usr/bin/env node
// JSON-LD Explorer — collaboration server.
//
//   EDITOR_PASSWORD=secret node server/index.js     → http://localhost:7860
//
// Serves the editor, signs people in with a shared password, keeps the shared
// documents (Yjs) in sync between browsers, saves them under DATA_DIR and,
// with HF_TOKEN + HF_DATASET, commits them to a Hugging Face dataset.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./src/config.js";
import { createAuth } from "./src/auth.js";
import { createStorage } from "./src/storage.js";
import { createRooms } from "./src/rooms.js";
import { createHfSync } from "./src/hf.js";
import { createHttp } from "./src/http.js";
import { buildVendorBundle } from "./src/vendor.js";
import { loadTemplates } from "./src/templates.js";

const VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

export async function startServer(overrides = {}) {
    const config = Object.assign(loadConfig(overrides.env || process.env), overrides.config || {});
    const quiet = Boolean(overrides.quiet);
    const log = (...a) => { if (!quiet) console.log(...a); };
    const auth = createAuth(config);
    const storage = createStorage(config.dataDir);
    const templates = loadTemplates(config.staticDir);
    let hfSync = null;
    const rooms = createRooms({
        storage,
        config,
        onActivity: (room, line) => { if (hfSync) hfSync.noteActivity(room.id, line.user && line.user.name, room.meta && room.meta.title); },
    });
    if (config.hf) hfSync = createHfSync(config, storage, rooms, { hub: overrides.hub });

    let ready = false;
    // A relay serves no page, so it needs no Yjs bundle for the browser.
    const vendor = config.serveApp ? buildVendorBundle().catch(err => { console.error(`[vendor] ${err.message}`); return null; }) : Promise.resolve(null);
    const { server } = createHttp({ config, auth, storage, rooms, hfSync, vendor, version: VERSION, templates, isReady: () => ready });

    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, resolve);
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : config.port;

    // Restore from the Hub before anyone can open a document.
    if (hfSync) await hfSync.init();
    if (config.defaultDoc && !storage.listDocIds().length) {
        const id = config.defaultDoc.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "main";
        const t = templates[config.defaultTemplate] || templates.ontology || templates.empty;
        await rooms.create(id, { title: config.defaultDoc, json: JSON.parse(JSON.stringify(t.doc)), user: { id: "server", name: "server", color: "#64748b" } });
        log(`[docs] created “${config.defaultDoc}” from the ${config.defaultTemplate} template`);
    }
    ready = true;

    const tick = setInterval(() => { rooms.tick().catch(() => {}); }, 60000);
    tick.unref();

    log(`JSON-LD Explorer ${VERSION} — collaboration server on http://localhost:${port}`);
    log(`  data: ${config.dataDir}${config.hf ? ` · Hugging Face dataset: ${config.hf.repo} (every ${config.hf.minutes} min)` : " · no Hugging Face sync (set HF_TOKEN and HF_DATASET)"}`);
    if (config.hfMisconfigured) console.warn("  ! HF_TOKEN and HF_DATASET must both be set for Hugging Face sync.");
    if (config.generatedPassword) log(`  password (EDITOR_PASSWORD was not set, generated for this run): ${config.password}`);
    else if (!config.authEnabled) console.warn("  ! no password: anyone who can reach this server can edit (ALLOW_NO_PASSWORD).");

    let stopping = null;
    async function stop() {
        if (stopping) return stopping;
        stopping = (async () => {
            clearInterval(tick);
            await new Promise(r => { server.close(() => r()); setTimeout(r, 2000).unref(); });
            await rooms.flushAll().catch(() => {});
            if (hfSync) await hfSync.stop();
            await rooms.closeAll().catch(() => {});
        })();
        return stopping;
    }
    return { server, port, config, rooms, storage, hfSync, stop, auth };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    startServer().then(app => {
        const shutdown = sig => {
            console.log(`[server] ${sig}: saving…`);
            const force = setTimeout(() => process.exit(1), 25000);
            app.stop().then(() => { clearTimeout(force); process.exit(0); });
        };
        process.on("SIGTERM", () => shutdown("SIGTERM"));
        process.on("SIGINT", () => shutdown("SIGINT"));
    }).catch(err => {
        console.error(`Could not start: ${err.message}`);
        process.exit(1);
    });
}

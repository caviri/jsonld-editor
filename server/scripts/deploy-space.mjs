#!/usr/bin/env node
/*
 * Deploy JSON-LD Explorer (with live collaboration) to a Hugging Face Docker
 * Space, or update one deployed before.
 *
 *   cd server && npm ci
 *   HF_TOKEN=hf_... node scripts/deploy-space.mjs you/jsonld-editor --password "a good one"
 *
 * Options
 *   --password <pw>        sets the EDITOR_PASSWORD secret (or env EDITOR_PASSWORD).
 *                          A new Space without one gets a generated password, printed once.
 *   --dataset <owner/name> sets the HF_DATASET variable (or env HF_DATASET): documents, history and versions are
 *                          committed to this dataset (it is created if missing, private).
 *   --dataset-token <tok>  sets the Space's HF_TOKEN secret, used for those commits
 *                          (or env DATASET_TOKEN). Use a token with write access to the dataset.
 *   --relay                only the relay: sign-in, rooms and the WebSocket, without the editor's files
 *                          (SERVE_APP=false). People open the static editor and paste the Space's address.
 *                          Editor files deployed before are removed from the Space.
 *   --allow-origins <list> sets the ALLOW_ORIGINS variable: the sites whose pages may connect,
 *                          e.g. "https://caviri.github.io" (default: any site; the password protects)
 *   --editor-url <url>     sets the EDITOR_URL variable: the static editor the relay's page links to
 *   --title <text>         the app and Space title (APP_TITLE variable)
 *   --private              create the Space private (default: public; the password protects it)
 *   --message <text>       commit message
 *   --dry-run              list what would be uploaded and set, change nothing
 *
 * The token in HF_TOKEN needs write access to the Space (and to create it).
 * Only the app's own files are uploaded; files you added to the Space are kept.
 */
import * as hub from "@huggingface/hub";
import { readFile, readdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { loadTemplates } from "../src/templates.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOP_FILES = ["Dockerfile", ".dockerignore", "LICENSE", "index.html", "server/package.json", "server/package-lock.json", "server/index.js", "server/README.md"];
const DIRS = ["css", "js", "data", "widgets", "collab", "server/src"];
const MANAGED = /^(css|js|data|widgets|collab|server)\//;
const SKIP = /(^|\/)(node_modules|\.collab-data|test)(\/|$)/;

function usage(msg) {
    if (msg) console.error(`error: ${msg}\n`);
    console.error("usage: HF_TOKEN=hf_... node scripts/deploy-space.mjs <owner/space> [--password pw] [--dataset owner/name] [--dataset-token tok] [--title text] [--private] [--dry-run]");
    process.exit(msg ? 2 : 0);
}

const { values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        password: { type: "string" },
        dataset: { type: "string" },
        "dataset-token": { type: "string" },
        title: { type: "string" },
        relay: { type: "boolean", default: false },
        "allow-origins": { type: "string" },
        "editor-url": { type: "string" },
        private: { type: "boolean", default: false },
        message: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
    },
});
if (opt.help) usage();
const space = positionals[0] || process.env.HF_SPACE;
if (!space || !/^[\w.-]+\/[\w.-]+$/.test(space)) usage("give the Space as owner/name");
const token = process.env.HF_TOKEN;
const dry = opt["dry-run"];
if (!token && !dry) usage("set HF_TOKEN to a token with write access");
const hubUrl = (process.env.HF_ENDPOINT || "https://huggingface.co").replace(/\/$/, "");
const password = opt.password || process.env.EDITOR_PASSWORD || "";
const dataset = opt.dataset || process.env.HF_DATASET || "";
const datasetToken = opt["dataset-token"] || process.env.DATASET_TOKEN || "";
if (dataset && !/^[\w.-]+\/[\w.-]+$/.test(dataset)) usage("give the dataset as owner/name");
const repo = { type: "space", name: space };
const creds = { accessToken: token, hubUrl };

async function walk(dir) {
    const out = [];
    for (const ent of await readdir(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${ent.name}`;
        if (SKIP.test(rel)) continue;
        if (ent.isDirectory()) out.push(...await walk(rel));
        else if (ent.isFile()) out.push(rel);
    }
    return out;
}

async function readme() {
    let text = await readFile(path.join(ROOT, "deploy", opt.relay ? "relay" : "huggingface", "README.md"), "utf8");
    if (opt.title) text = text.replace(/^title: .*$/m, `title: ${opt.title.replace(/[\r\n]/g, " ").slice(0, 80)}`);
    return text;
}

async function api(method, route, body) {
    const res = await fetch(`${hubUrl}/api/spaces/${space}/${route}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${route} ${body && body.key ? `(${body.key}) ` : ""}failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
}

const setSecret = (key, value, description) => api("POST", "secrets", { key, value, description });
const setVariable = (key, value, description) => api("POST", "variables", { key, value, description });

// A relay has the server, the shared document model and the templates; nothing of the editor.
const RELAY_TOP = ["LICENSE", "server/package.json", "server/package-lock.json", "server/index.js", "server/README.md", "collab/model.js"];
const files = opt.relay ? [...RELAY_TOP] : [...TOP_FILES];
for (const d of opt.relay ? ["server/src"] : DIRS) files.push(...await walk(d));
const ops = [];
for (const rel of files) {
    const content = await readFile(path.join(ROOT, rel));
    ops.push({ operation: "addOrUpdate", path: rel, content: new Blob([content]) });
}
if (opt.relay) {
    ops.push({ operation: "addOrUpdate", path: "Dockerfile", content: new Blob([await readFile(path.join(ROOT, "deploy", "relay", "Dockerfile"))]) });
    // The templates for new rooms come from js/io.js, which a relay does not have.
    const templates = loadTemplates(ROOT);
    delete templates.sample;
    ops.push({ operation: "addOrUpdate", path: "server/src/templates.json", content: new Blob([JSON.stringify(templates, null, 1)]) });
}
ops.push({ operation: "addOrUpdate", path: "README.md", content: new Blob([await readme()]) });

const subdomain = `${space.replace("/", "-")}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
console.log(`Space ${space}: ${ops.length} files${dry ? " (dry run)" : ""}`);
if (dry) {
    ops.forEach(o => console.log(`  ${o.path}`));
    console.log(`Would set: ${[password && "EDITOR_PASSWORD secret", dataset && "HF_DATASET variable", datasetToken && "HF_TOKEN secret", opt.title && "APP_TITLE variable", `SERVE_APP=${opt.relay ? "false" : "true"} variable`, opt["allow-origins"] && "ALLOW_ORIGINS variable", opt["editor-url"] && "EDITOR_URL variable"].filter(Boolean).join(", ") || "nothing"}`);
    process.exit(0);
}

const exists = await hub.repoExists({ repo, ...creds });
if (!exists) {
    await hub.createRepo({ repo, ...creds, sdk: "docker", visibility: opt.private ? "private" : "public" });
    console.log(`Created the Space (${opt.private ? "private" : "public"}).`);
} else {
    // Remove app files that no longer exist (renamed or deleted), keep everything else.
    const keep = new Set(ops.map(o => o.path));
    for await (const f of hub.listFiles({ repo, ...creds, recursive: true })) {
        if (f.type === "file" && (MANAGED.test(f.path) || TOP_FILES.includes(f.path)) && !keep.has(f.path)) ops.push({ operation: "delete", path: f.path });
    }
}

const removed = ops.filter(o => o.operation === "delete").length;
await hub.commit({ repo, ...creds, title: opt.message || "Deploy JSON-LD Explorer", operations: ops });
console.log(`Uploaded ${ops.length - removed} files${removed ? `, removed ${removed}` : ""}.`);

let generated = "";
if (password) await setSecret("EDITOR_PASSWORD", password, "The password people enter to join");
else if (!exists) {
    generated = randomBytes(12).toString("base64url");
    await setSecret("EDITOR_PASSWORD", generated, "The password people enter to join");
}
if (!exists) await setSecret("SESSION_SECRET", randomBytes(32).toString("hex"), "Signs the sign-in tokens");
if (opt.title) await setVariable("APP_TITLE", opt.title, "Title shown on the sign-in screen");
await setVariable("SERVE_APP", opt.relay ? "false" : "true", "false: a relay only, the editor is not served here");
if (opt["allow-origins"]) await setVariable("ALLOW_ORIGINS", opt["allow-origins"], "Sites whose pages may connect to this server");
if (opt["editor-url"]) await setVariable("EDITOR_URL", opt["editor-url"], "The static editor the relay's page links to");
if (dataset) await setVariable("HF_DATASET", dataset, "Dataset the documents are committed to");
if (datasetToken) await setSecret("HF_TOKEN", datasetToken, "Token with write access to HF_DATASET");

console.log("");
console.log(`  Space:  ${hubUrl}/spaces/${space}`);
console.log(opt.relay
    ? `  Relay:  https://${subdomain}.hf.space   (paste this address in the editor's 👥 Together, with the password)`
    : `  App:    https://${subdomain}.hf.space   (share this link and the password)`);
if (generated) console.log(`  Password (generated, shown once): ${generated}`);
if (dataset && !datasetToken) console.log(`  Note: add a HF_TOKEN secret with write access to ${dataset} in the Space settings, or the documents are not committed.`);
if (!dataset) console.log("  Note: a free Space forgets its files when it restarts. Set --dataset (and --dataset-token) to keep the documents in a dataset.");
console.log("  The Space builds now: it is up in a minute or two.");

// The browser side of collaboration needs Yjs, its protocols and the
// WebSocket provider as ES modules, all sharing one copy of Yjs. They are
// bundled once at start-up (esbuild, in memory) from the versions in
// package-lock.json and served as /vendor/collab-deps.mjs, so the browser and
// the server always speak the same protocol version.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const ENTRY = `
export * as Y from "yjs";
export { WebsocketProvider } from "y-websocket";
export * as awarenessProtocol from "y-protocols/awareness";
`;

export async function buildVendorBundle() {
    const esbuild = await import("esbuild");
    const result = await esbuild.build({
        stdin: { contents: ENTRY, resolveDir: path.resolve(here, ".."), sourcefile: "collab-deps-entry.js", loader: "js" },
        bundle: true,
        format: "esm",
        platform: "browser",
        target: ["es2020"],
        minify: true,
        legalComments: "eof",
        write: false,
        logLevel: "silent",
    });
    const versions = ["yjs", "y-websocket", "y-protocols", "lib0"].map(name => {
        try { return `${name}@${require(`${name}/package.json`).version}`; } catch (_) { return name; }
    }).join(", ");
    const code = `/* Bundled by jsonld-editor's collaboration server: ${versions}. MIT licensed (see the notices below). */\n${result.outputFiles[0].text}`;
    const body = Buffer.from(code, "utf8");
    return { body, etag: `"${createHash("sha1").update(body).digest("hex").slice(0, 16)}"`, versions };
}

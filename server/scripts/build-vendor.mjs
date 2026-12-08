// Writes collab/vendor/collab-deps.mjs: Yjs, its protocols and the WebSocket
// provider in one ES module, from the versions in package-lock.json. The
// static editor (GitHub Pages…) loads this file when someone connects it to a
// collaboration server; the server itself serves the same build from memory.
// Run it after changing those dependencies: `npm run build:vendor`
// (`npm test` fails when the file is out of date).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildVendorBundle } from "../src/vendor.js";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "collab", "vendor", "collab-deps.mjs");
const v = await buildVendorBundle();
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, v.body);
console.log(`${path.relative(process.cwd(), out)}: ${(v.body.length / 1024).toFixed(0)} kB (${v.versions})`);

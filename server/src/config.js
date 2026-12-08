// Settings, all from environment variables (Hugging Face Space: Settings →
// Variables and secrets). See server/README.md for the full list.
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function bool(v, dflt) {
    if (v === undefined || v === "") return dflt;
    return /^(1|true|yes|on)$/i.test(String(v).trim());
}

function num(v, dflt, min = 0) {
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : dflt;
}

export function loadConfig(env = process.env) {
    const onSpace = Boolean(env.SPACE_ID);
    let password = env.EDITOR_PASSWORD || env.PASSWORD || "";
    let generatedPassword = false;
    if (!password && !bool(env.ALLOW_NO_PASSWORD, false)) {
        password = randomBytes(9).toString("base64url");
        generatedPassword = true;
    }
    const dataDir = env.DATA_DIR || (onSpace ? "/data" : path.resolve(here, "..", ".collab-data"));
    const hfToken = env.HF_TOKEN || "";
    const hfDataset = (env.HF_DATASET || env.HF_DATASET_REPO || "").trim();
    return {
        port: env.PORT === undefined || String(env.PORT).trim() === "" ? 7860 : num(env.PORT, 7860, 0), // 0: any free port (tests)
        host: env.HOST || "0.0.0.0",
        title: env.APP_TITLE || "JSON-LD Explorer",
        password,
        generatedPassword,
        authEnabled: Boolean(password),
        sessionSecret: env.SESSION_SECRET || "",
        sessionDays: num(env.SESSION_DAYS, 7, 0.01),
        staticDir: path.resolve(env.STATIC_DIR || path.resolve(here, "..", "..")),
        dataDir: path.resolve(dataDir),
        defaultDoc: env.DEFAULT_DOC === undefined ? "main" : env.DEFAULT_DOC.trim(),
        defaultTemplate: env.DEFAULT_TEMPLATE || "ontology",
        maxDocs: num(env.MAX_DOCS, 200, 1),
        maxDocBytes: num(env.MAX_DOC_MB, 20, 0.1) * 1024 * 1024,
        maxUsersPerDoc: num(env.MAX_USERS_PER_DOC, 50, 1),
        autoVersionMinutes: num(env.AUTO_VERSION_MINUTES, 30, 0),
        keepAutoVersions: num(env.KEEP_AUTO_VERSIONS, 48, 1),
        logKeep: num(env.LOG_KEEP, 2000, 100),
        trustProxy: bool(env.TRUST_PROXY, onSpace),
        allowFraming: env.ALLOW_FRAMING || "'self' https://huggingface.co https://*.hf.space",
        // Pages on other sites (the static editor on GitHub Pages…) that may connect: "*" or a list of origins.
        allowOrigins: (env.ALLOW_ORIGINS === undefined || env.ALLOW_ORIGINS.trim() === "" ? "*" : env.ALLOW_ORIGINS).split(",").map(s => s.trim().replace(/\/+$/, "")).filter(Boolean),
        // false: a relay only. The editor is not served here; people open it elsewhere and paste this server's address.
        serveApp: bool(env.SERVE_APP, true),
        editorUrl: (env.EDITOR_URL || "https://caviri.github.io/jsonld-editor/").trim(),
        publicUrl: (env.PUBLIC_URL || (env.SPACE_HOST ? `https://${env.SPACE_HOST}/` : "")).trim(),
        hf: hfToken && hfDataset ? {
            token: hfToken,
            repo: hfDataset,
            minutes: num(env.HF_SYNC_MINUTES, 5, 0.1),
            nodeFiles: bool(env.HF_NODE_FILES, true),
            private: bool(env.HF_DATASET_PRIVATE, true),
            hubUrl: env.HF_ENDPOINT || undefined,
        } : null,
        hfMisconfigured: Boolean(hfToken) !== Boolean(hfDataset),
        onSpace,
        spaceId: env.SPACE_ID || "",
    };
}

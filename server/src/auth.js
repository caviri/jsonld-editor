// Shared-password sign-in. Everyone who knows the password (EDITOR_PASSWORD)
// can join; each person picks the name shown to the others. The server signs a
// token with that name, so changes are attributed to it. Changing the
// password signs everybody out.
//
// A guest link carries an invitation signed the same way: it lets someone in
// without the password, into one room only, until the invitation expires.
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";

const PALETTE = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#b45309"];

export function colorFor(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return PALETTE[h % PALETTE.length];
}

export function cleanName(name) {
    return String(name || "")
        .normalize("NFC")
        .replace(/[\u0000-\u001f\u007f<>]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40);
}

/**
 * The role a signed payload gives: "edit" when it has none (every token and invitation
 * made before roles existed), "read" for anything else that is not "edit" — an unknown
 * role never gets more than looking.
 */
export function roleOf(value) {
    return value === undefined || value === null || value === "edit" ? "edit" : "read";
}

export function createAuth(config) {
    const secret = createHash("sha256")
        .update(`jsonld-editor-session\n${config.sessionSecret}\n${config.password}`)
        .digest();
    const attempts = new Map(); // ip -> { count, first }
    const WINDOW = 10 * 60 * 1000;
    const MAX_ATTEMPTS = 12;
    const MAX_INVITE_HOURS = 30 * 24;

    function sign(payload) {
        const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
        const mac = createHmac("sha256", secret).update(body).digest("base64url");
        return `${body}.${mac}`;
    }

    function verify(token) {
        if (!config.authEnabled) return { id: "anon", name: "Guest", color: colorFor("Guest"), exp: Infinity };
        if (typeof token !== "string" || token.length > 2048) return null;
        const dot = token.indexOf(".");
        if (dot < 1) return null;
        const body = token.slice(0, dot);
        const mac = Buffer.from(token.slice(dot + 1), "base64url");
        const expected = createHmac("sha256", secret).update(body).digest();
        if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
        try {
            const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
            if (!p || typeof p.exp !== "number" || p.exp < Date.now()) return null;
            if (p.k) return null; // an invitation is not a session
            const user = { id: String(p.id || ""), name: cleanName(p.name) || "Someone", color: /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : colorFor(p.name), exp: p.exp };
            if (p.scope) user.scope = String(p.scope); // a guest: this room only
            const role = roleOf(p.role);               // absent (tokens from before roles): an editor
            if (role === "read") user.role = role;
            return user;
        } catch (_) {
            return null;
        }
    }

    function passwordMatches(given) {
        if (!config.authEnabled) return true;
        const a = createHash("sha256").update(String(given || "")).digest();
        const b = createHash("sha256").update(config.password).digest();
        return timingSafeEqual(a, b);
    }

    function rateLimited(ip) {
        const now = Date.now();
        const rec = attempts.get(ip);
        if (!rec || now - rec.first > WINDOW) return false;
        return rec.count >= MAX_ATTEMPTS;
    }

    function noteFailure(ip) {
        const now = Date.now();
        const rec = attempts.get(ip);
        if (!rec || now - rec.first > WINDOW) attempts.set(ip, { count: 1, first: now });
        else rec.count += 1;
        if (attempts.size > 10000) attempts.clear();
    }

    /**
     * An invitation to one room, valid for `hours` (1 hour to 30 days).
     * role "read": the guest can look, not edit. Anything else is an editor, as before roles existed.
     */
    function createInvite({ doc, hours, by, role }) {
        const h = Math.min(MAX_INVITE_HOURS, Math.max(1, Number(hours) || 24));
        const exp = Date.now() + h * 3600 * 1000;
        const payload = { k: "inv", doc, exp, by: cleanName(by) };
        if (role === "read") payload.role = "read";
        return { token: sign(payload), exp, role: payload.role || "edit" };
    }

    /** { doc, exp, by, role } or null */
    function verifyInvite(token) {
        if (typeof token !== "string" || token.length > 2048) return null;
        const dot = token.indexOf(".");
        if (dot < 1) return null;
        const body = token.slice(0, dot);
        const mac = Buffer.from(token.slice(dot + 1), "base64url");
        const expected = createHmac("sha256", secret).update(body).digest();
        if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
        try {
            const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
            if (!p || p.k !== "inv" || typeof p.doc !== "string" || typeof p.exp !== "number" || p.exp < Date.now()) return null;
            return { doc: p.doc, exp: p.exp, by: cleanName(p.by), role: roleOf(p.role) };
        } catch (_) {
            return null;
        }
    }

    /** { token, user } or { error, status }. With `invite` (a guest link) no password is needed. */
    function login({ password, name, color, id, invite }, ip) {
        if (rateLimited(ip)) return { status: 429, error: "Too many attempts. Wait a few minutes and try again." };
        const n = cleanName(name);
        if (!n) return { status: 400, error: "Choose a name: it is shown to the others next to your changes." };
        let guest = null;
        if (invite && config.authEnabled) {
            guest = verifyInvite(invite);
            if (!guest) {
                noteFailure(ip);
                return { status: 401, error: "This invitation has expired or is not valid. Ask for a new one, or enter the password." };
            }
        } else if (!passwordMatches(password)) {
            noteFailure(ip);
            return { status: 401, error: "Wrong password." };
        }
        const user = {
            id: /^[a-z0-9]{6,32}$/i.test(id || "") ? id : randomBytes(8).toString("hex"),
            name: n,
            color: /^#[0-9a-f]{6}$/i.test(color || "") ? color : colorFor(n),
        };
        let exp = Date.now() + config.sessionDays * 24 * 3600 * 1000;
        if (guest) {
            // A guest's access ends when the invitation does.
            user.scope = guest.doc;
            exp = guest.exp;
            // The role comes from the signed invitation only: nothing the browser sends can change it.
            if (guest.role === "read") user.role = "read";
        }
        return { token: sign(Object.assign({ exp }, user)), user: Object.assign({ exp }, user) };
    }

    return { login, verify, sign, createInvite, verifyInvite };
}

export function tokenFrom(req, url) {
    const h = req.headers.authorization || "";
    if (h.startsWith("Bearer ")) return h.slice(7).trim();
    const q = url && url.searchParams.get("token");
    return q || null;
}

// End-to-end: the features of the editor a person or an agent relies on, one
// by one, through the real page in Chrome (puppeteer-core). The page is the
// repository as a plain static site (no collaboration server, no sign-in);
// every test opens its own tab with an empty localStorage.
// Run with `npm run test:e2e`; set CHROME_PATH if Chrome is not found.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { SKIP, launch, staticSite, until, sleep, onScreen, layoutDone } from "./helpers.js";

const LAB = "https://example.org/labs#";
const PREFIXES = {
    lab: LAB,
    rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    rdfs: "http://www.w3.org/2000/01/rdf-schema#",
    owl: "http://www.w3.org/2002/07/owl#",
    xsd: "http://www.w3.org/2001/XMLSchema#",
};
/** Two classes, one property, two laboratories and three researchers who work in them. */
const LABS = JSON.stringify({
    "@context": PREFIXES,
    "@graph": [
        { "@id": "lab:Laboratory", "@type": "owl:Class", "rdfs:label": "Laboratory" },
        { "@id": "lab:Researcher", "@type": "owl:Class", "rdfs:label": "Researcher" },
        { "@id": "lab:worksIn", "@type": "owl:ObjectProperty", "rdfs:label": "works in" },
        { "@id": "lab:lab-one", "@type": "lab:Laboratory", "rdfs:label": "Lab One" },
        { "@id": "lab:lab-two", "@type": "lab:Laboratory", "rdfs:label": "Lab Two" },
        { "@id": "lab:ada", "@type": "lab:Researcher", "rdfs:label": "Ada", "lab:worksIn": { "@id": "lab:lab-one" } },
        { "@id": "lab:bob", "@type": "lab:Researcher", "rdfs:label": "Bob", "lab:worksIn": { "@id": "lab:lab-two" } },
        { "@id": "lab:cy", "@type": "lab:Researcher", "rdfs:label": "Cy", "lab:worksIn": { "@id": "lab:lab-one" } },
    ],
}, null, 2);
const PEOPLE = ["ada", "bob", "cy"].map(n => LAB + n);

let browser;
let ctx;
let site;

before(async () => {
    if (SKIP) return;
    site = await staticSite();
    browser = await launch();
    // One context for all the tabs: the scripts from the CDN and the engine are fetched once.
    ctx = await browser.createBrowserContext();
});

after(async () => {
    if (browser) await browser.close();
    if (site) await site.close();
});

// ── Helpers ──

/**
 * A tab with the editor ready: the sample is drawn and laid out, the welcome page is closed
 * and agent calls run without the "follow" pauses. `page.errors` collects what the page threw.
 */
async function editor(t, { welcome = false } = {}) {
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.errors = [];
    page.on("pageerror", e => page.errors.push(e.message));
    // An empty storage for this tab's first load only: a reload inside a test keeps what the test saved.
    await page.evaluateOnNewDocument(() => {
        if (sessionStorage.getItem("test-tab")) return;
        sessionStorage.setItem("test-tab", "1");
        localStorage.clear();
    });
    t.after(() => page.close());
    await page.goto(site.base, { waitUntil: "domcontentloaded" });
    await booted(page, { welcome });
    return page;
}

async function booted(page, { welcome = false } = {}) {
    await until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.graph.order > 0, null, 30000);
    await page.evaluate(() => jsonldEditor.agents.setSetting("follow", false));
    if (!welcome) {
        await until(page, () => document.getElementById("welcome-overlay"));
        await page.evaluate(() => jsonldEditor.app.welcome.close());
        await until(page, () => !document.getElementById("welcome-overlay"));
    }
    await settled(page);
}

/** The layout has finished and the camera has stopped moving. */
async function settled(page) {
    await layoutDone(page);
    await page.evaluate(() => new Promise(resolve => {
        const cam = jsonldEditor.sigma.getCamera();
        let last = JSON.stringify(cam.getState());
        let same = 0;
        const tick = () => {
            const now = JSON.stringify(cam.getState());
            same = now === last && !cam.isAnimated() ? same + 1 : 0;
            last = now;
            if (same >= 8) resolve(); else setTimeout(tick, 25);
        };
        setTimeout(tick, 60);
    }));
}

/** Open a document and wait until it is drawn and still. */
async function load(page, text, name) {
    await page.evaluate((x, n) => { jsonldEditor.app.loadText(x, n); }, text, name);
    await until(page, ([n, doc]) => jsonldEditor.app.getFileName() === n && JSON.stringify(jsonldEditor.state.doc) === doc && jsonldEditor.graph.order > 0, [name, JSON.stringify(JSON.parse(text))]);
    await settled(page);
}

/** Run a WebMCP tool the way an agent does. */
const call = (page, name, input = {}) => page.evaluate((n, i) => jsonldEditor.agents.call(n, i), name, input);
const docGraph = page => page.evaluate(() => jsonldEditor.state.doc["@graph"]);
const places = page => page.evaluate(() => {
    const g = jsonldEditor.graph;
    return Object.fromEntries(g.nodes().sort().map(id => [id, [Math.round(g.getNodeAttribute(id, "x") * 10) / 10, Math.round(g.getNodeAttribute(id, "y") * 10) / 10]]));
});
const camera = page => page.evaluate(() => jsonldEditor.sigma.getCamera().getState());
/** A point of the graph (graph coordinates) on the page, in whole pixels. */
const toScreen = (page, x, y) => page.evaluate(([gx, gy]) => {
    const p = jsonldEditor.sigma.graphToViewport({ x: gx, y: gy });
    const r = document.getElementById("graph-container").getBoundingClientRect();
    return { x: Math.round(r.left + p.x), y: Math.round(r.top + p.y) };
}, [x, y]);
/** The tags drawn on the link between two nodes. */
const linkTags = (page, from, to) => page.evaluate(([s, o]) => {
    const g = jsonldEditor.graph;
    const e = g.edges().find(x => g.source(x) === s && g.target(x) === o);
    return e ? (g.getEdgeAttribute(e, "tags") || []).map(x => x.text) : null;
}, [from, to]);
/** Right-click a place of the page and wait for the canvas menu; returns its labels. */
async function rightClick(page, at) {
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.waitForSelector(".canvas-menu");
    return page.$$eval(".canvas-menu-item .canvas-menu-label", els => els.map(e => e.textContent));
}
const menuClick = (page, label) => page.evaluate(l => {
    const b = [...document.querySelectorAll(".canvas-menu-item")].find(x => x.querySelector(".canvas-menu-label").textContent === l);
    if (!b) throw new Error(`no menu item "${l}"`);
    b.click();
}, label);
/** The middle of the link between two nodes, on the page. */
async function linkMiddle(page, from, to) {
    const a = await onScreen(page, from);
    const b = await onScreen(page, to);
    return { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
}
/** Click an entry of the layout menu ⊞ (opened first when it is closed). */
async function layoutMenu(page, selector) {
    if (!(await page.$eval("#layout-menu", m => m.classList.contains("visible")))) await page.click("#layout-toggle");
    await page.waitForSelector(`#layout-menu.visible ${selector}`);
    await page.click(`#layout-menu ${selector}`);
}
/** Each class of the graph as a circle around its nodes; `gap` is the smallest distance between two circles. */
const classGroups = page => page.evaluate(() => {
    const groups = new Map();
    jsonldEditor.graph.forEachNode((id, a) => { if (!groups.has(a.nodeType)) groups.set(a.nodeType, []); groups.get(a.nodeType).push([a.x, a.y]); });
    const list = [...groups.entries()].map(([type, pts]) => {
        const x = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        const y = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        return { type, x, y, r: Math.max(...pts.map(p => Math.hypot(p[0] - x, p[1] - y))) };
    });
    let gap = Infinity;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) gap = Math.min(gap, Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y) - list[i].r - list[j].r);
    return { classes: list.map(g => g.type).sort(), gap };
});
/** The rows the nodes stand on, and how many links point up or down. */
const rows = page => page.evaluate(() => {
    const ys = new Set();
    jsonldEditor.graph.forEachNode((id, a) => ys.add(Math.round(a.y)));
    let up = 0; let down = 0;
    jsonldEditor.graph.forEachEdge((e, a, s, t, sa, ta) => { if (ta.y > sa.y + 1) up += 1; else if (ta.y < sa.y - 1) down += 1; });
    return { rows: ys.size, up, down };
});
const linksHidden = page => page.evaluate(() => {
    const reduce = jsonldEditor.sigma.getSetting("edgeReducer");
    const e = jsonldEditor.graph.edges()[0];
    return Boolean(reduce && reduce(e, jsonldEditor.graph.getEdgeAttributes(e)).hidden);
});
const noErrors = page => assert.deepEqual(page.errors, []);

// ── 1. Layouts ──

test("layouts: areas keep the classes apart, layers put them on rows, square links relay out and return", { skip: SKIP }, async t => {
    const page = await editor(t);
    assert.equal(await page.evaluate(() => jsonldEditor.app.getLayout()), "areas", "the instance view starts with areas by class");
    const areas = await classGroups(page);
    assert.deepEqual(areas.classes, ["Article", "Contribution", "Membership", "Organization", "Person", "Repository"]);
    assert.ok(areas.gap > 0, `every class has its own area: the nearest two are ${areas.gap} apart`);
    const areaPlaces = await places(page);
    const nodes = Object.keys(areaPlaces).length;

    await layoutMenu(page, ".layout-menu-item[data-layout=layered]");
    await until(page, () => jsonldEditor.app.getLayout() === "layered");
    await settled(page);
    const layered = await rows(page);
    assert.ok(layered.rows >= 3 && layered.rows <= nodes / 2, `the nodes stand on a few rows: ${layered.rows} rows for ${nodes} nodes`);
    assert.ok(layered.up > layered.down, `most links point up: ${layered.up} up, ${layered.down} down`);
    assert.ok((await classGroups(page)).gap < 0, "layers mix the classes");
    const layeredPlaces = await places(page);

    await layoutMenu(page, ".layout-menu-item[data-layout=areas]");
    await until(page, () => jsonldEditor.app.getLayout() === "areas");
    await settled(page);
    assert.deepEqual(await places(page), areaPlaces, "areas is the same arrangement every time");
    assert.equal(await linksHidden(page), false);

    // Square links: laid out in layers, Sigma's own links hidden (they are drawn with right angles under the nodes).
    await layoutMenu(page, "#toggle-square-links");
    await until(page, () => jsonldEditor.app.getCanvas().settings().square && jsonldEditor.app.getLayout() === "layered");
    await settled(page);
    assert.deepEqual(await places(page), layeredPlaces);
    assert.equal(await linksHidden(page), true);
    assert.match(await page.$eval("#toggle-square-links", b => `${b.className} ${b.textContent}`), /active.*Square links ✓/);

    // Curved links switch square links off (and the layout returns); square switches curved off.
    await layoutMenu(page, "#toggle-curved-links");
    await until(page, () => jsonldEditor.app.getCanvas().settings().curved && jsonldEditor.app.getLayout() === "areas");
    await settled(page);
    let s = await page.evaluate(() => jsonldEditor.app.getCanvas().settings());
    assert.deepEqual([s.square, s.curved], [false, true]);
    assert.deepEqual(await places(page), areaPlaces);
    assert.equal(await linksHidden(page), true, "curved links are drawn on the layer too");
    assert.equal(await page.$eval("#toggle-square-links", b => b.classList.contains("active")), false);

    await layoutMenu(page, "#toggle-square-links");
    await until(page, () => jsonldEditor.app.getCanvas().settings().square && jsonldEditor.app.getLayout() === "layered");
    s = await page.evaluate(() => jsonldEditor.app.getCanvas().settings());
    assert.deepEqual([s.square, s.curved], [true, false]);
    assert.equal(await page.$eval("#toggle-curved-links", b => b.classList.contains("active")), false);
    await settled(page);

    // Off again: back to the layout there was before.
    await layoutMenu(page, "#toggle-square-links");
    await until(page, () => !jsonldEditor.app.getCanvas().settings().square && jsonldEditor.app.getLayout() === "areas");
    await settled(page);
    assert.deepEqual(await places(page), areaPlaces);
    assert.equal(await linksHidden(page), false);
    noErrors(page);
});

// ── 2. Agent quick start ──

test("agent quick start: get_started, start_blank_document, quick_add with what it skips, quick_remove", { skip: SKIP }, async t => {
    const page = await editor(t);
    const first = await call(page, "get_started");
    assert.equal(first.ok, true);
    assert.equal(first.now.document, "sample.jsonld");
    assert.equal(first.now.blank, false);
    assert.equal(first.now.describedNodes, 33);
    assert.match(first.nextCall, /^get_document_overview/);

    const blank = await call(page, "start_blank_document", { name: "labs", namespace: LAB, prefix: "lab" });
    assert.deepEqual([blank.ok, blank.name, blank.namespace, blank.prefix], [true, "labs.jsonld", LAB, "lab"]);
    const second = await call(page, "get_started");
    assert.deepEqual(second.now, { document: "labs.jsonld", blank: true, describedNodes: 0, namespaceForNewTerms: LAB, editsAllowed: true });
    assert.match(second.nextCall, /^quick_add/);
    assert.equal(await page.evaluate(() => jsonldEditor.graph.order), 0);

    const added = await call(page, "quick_add", {
        classes: ["Laboratory", "Researcher", { label: "Wet laboratory", subclass_of: ["Laboratory"] }],
        instances: [{ label: "Lab One", type: "Wet laboratory" }, { label: "Ada", type: "Researcher" }, { label: "Ghost", type: "Nothing known" }],
        links: [
            { from: "Ada", property: "works in", to: "Lab One" },
            { from: "Lab One", property: "founded in", value: 1999 },
            { from: "Ada", property: "knows", to: "Nobody" },
            { from: "Ada", to: "Lab One" },
        ],
    });
    assert.deepEqual(added, {
        ok: true,
        classes: ["lab:Laboratory", "lab:Researcher", "lab:WetLaboratory"],
        instances: ["lab:lab-one", "lab:ada"],
        propertiesDeclared: ["lab:worksIn", "lab:foundedIn"],
        links: 2,
        skipped: ['Ghost: unknown type "Nothing known"', "link Ada → Nobody: target not found", "link Ada → Lab One: no property"],
    });
    assert.deepEqual(await docGraph(page), [
        { "@id": "lab:Laboratory", "@type": "owl:Class", "rdfs:label": "Laboratory" },
        { "@id": "lab:Researcher", "@type": "owl:Class", "rdfs:label": "Researcher" },
        { "@id": "lab:WetLaboratory", "@type": "owl:Class", "rdfs:label": "Wet laboratory", "rdfs:subClassOf": { "@id": "lab:Laboratory" } },
        { "@id": "lab:worksIn", "@type": "owl:ObjectProperty", "rdfs:label": "works in" },
        { "@id": "lab:foundedIn", "@type": "owl:DatatypeProperty", "rdfs:label": "founded in" },
        { "@id": "lab:lab-one", "@type": "lab:WetLaboratory", "rdfs:label": "Lab One", "lab:foundedIn": 1999 },
        { "@id": "lab:ada", "@type": "lab:Researcher", "rdfs:label": "Ada", "lab:worksIn": { "@id": "lab:lab-one" } },
    ]);
    await until(page, ns => jsonldEditor.graph.hasEdge(`${ns}ada`, `${ns}lab-one`), LAB);

    // A second call names what exists by its label, and says what is already there.
    const more = await call(page, "quick_add", {
        classes: ["Researcher"],
        instances: [{ label: "Grace", type: "Researcher" }],
        links: [{ from: "Grace", property: "works in", to: "Lab One" }],
    });
    assert.deepEqual(more, { ok: true, classes: [], instances: ["lab:grace"], propertiesDeclared: [], links: 1, skipped: ["lab:Researcher already exists"] });
    assert.deepEqual((await docGraph(page)).find(n => n["@id"] === "lab:grace"), { "@id": "lab:grace", "@type": "lab:Researcher", "rdfs:label": "Grace", "lab:worksIn": { "@id": "lab:lab-one" } });
    const nothing = await call(page, "quick_add", { instances: [{ label: "X", type: "Unknown thing" }] });
    assert.equal(nothing.ok, false);
    assert.match(nothing.error, /^Nothing was added\. X: unknown type/);

    // Nodes by label in the other tools too.
    const ada = await call(page, "describe_node", { id: "Ada" });
    assert.equal(ada.ok, true);
    assert.match(JSON.stringify(ada), /lab:ada/);

    // quick_remove: by label, by prefixed name, and what it did not find.
    const removed = await call(page, "quick_remove", { nodes: ["Lab One", "lab:foundedIn", "Nope"] });
    assert.deepEqual(removed, { ok: true, removedNodes: 2, removedReferences: 2, notFound: ["Nope"] });
    const left = await docGraph(page);
    assert.deepEqual(left.map(n => n["@id"]), ["lab:Laboratory", "lab:Researcher", "lab:WetLaboratory", "lab:worksIn", "lab:ada", "lab:grace"]);
    assert.deepEqual(left.find(n => n["@id"] === "lab:ada"), { "@id": "lab:ada", "@type": "lab:Researcher", "rdfs:label": "Ada" }, "the link to the removed node went with it");
    const none = await call(page, "quick_remove", { nodes: ["Nope"] });
    assert.equal(none.ok, false);

    // One call is one step of the person's undo history.
    await page.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.undo());
    await until(page, () => (jsonldEditor.state.doc["@graph"] || []).some(n => n["@id"] === "lab:lab-one"));
    assert.equal((await docGraph(page)).length, 8);

    await t.test("a new document and the first edit right after it are two undo steps", async () => {
        assert.equal((await call(page, "start_blank_document", { name: "second" })).ok, true);
        assert.equal((await call(page, "quick_add", { classes: ["A", "B"] })).ok, true);
        assert.equal((await docGraph(page)).length, 2);
        await page.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.undo());
        await until(page, () => (jsonldEditor.state.doc["@graph"] || []).length !== 2);
        assert.deepEqual(await docGraph(page), [], "one undo takes back quick_add only: the blank document is left");
    });
    noErrors(page);
});

// ── 3. Tags on links ──

test("link tags: an rdf:Statement by default, @annotation with the setting, drawn on the link, read by SPARQL, removed from the menu", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const [ada, one] = [`${LAB}ada`, `${LAB}lab-one`];
    assert.deepEqual(await linkTags(page, ada, one), []);

    // By an agent, JSON-LD 1.1 (the default): a statement about the triple.
    const tagged = await call(page, "tag_link", { from: "Ada", property: "works in", to: "Lab One", tag: "since 2019" });
    assert.deepEqual(tagged, { ok: true, from: "lab:ada", property: "lab:worksIn", to: "lab:lab-one", tag: "since 2019" });
    await until(page, ([s, o]) => { const g = jsonldEditor.graph; const e = g.edges().find(x => g.source(x) === s && g.target(x) === o); return e && (g.getEdgeAttribute(e, "tags") || []).length === 1; }, [ada, one]);
    const statement = (await docGraph(page)).find(n => n["@type"] === "rdf:Statement");
    assert.match(statement["@id"], /^_:tag-/);
    assert.deepEqual(Object.assign({}, statement, { "@id": "_:tag" }), {
        "@id": "_:tag", "@type": "rdf:Statement", "rdf:subject": { "@id": "lab:ada" }, "rdf:predicate": { "@id": "lab:worksIn" }, "rdf:object": { "@id": "lab:lab-one" }, "rdfs:label": "since 2019",
    });
    assert.deepEqual(await linkTags(page, ada, one), ["since 2019"]);
    assert.deepEqual(await page.evaluate(() => jsonldEditor.graph.nodes().filter(id => /^_:/.test(id))), [], "the statement is not drawn as a node");
    assert.equal(await page.evaluate(() => jsonldEditor.graph.order), 8);

    const noLink = await call(page, "tag_link", { from: "Lab One", property: "works in", to: "Ada", tag: "x" });
    assert.equal(noLink.ok, false);
    assert.match(noLink.error, /There is no link lab:lab-one —lab:worksIn→ lab:ada/);

    // By hand, with "JSON-LD 1.2 annotations" on: written on the link's own value.
    await page.evaluate(() => jsonldEditor.app.getCanvas().setSetting("annotations", true));
    await settled(page);
    let labels = await rightClick(page, await linkMiddle(page, ada, one));
    assert.ok(labels.includes("Tag this link…") && labels.includes("Remove the tag “since 2019”"), `the link's menu: ${labels}`);
    await menuClick(page, "Tag this link…");
    await page.waitForSelector(".canvas-tag-input");
    await until(page, () => document.activeElement === document.querySelector(".canvas-tag-input"));
    await page.keyboard.type("to verify");
    await page.keyboard.press("Enter");
    await until(page, () => JSON.stringify(jsonldEditor.state.doc).includes("@annotation"));
    assert.deepEqual((await docGraph(page)).find(n => n["@id"] === "lab:ada")["lab:worksIn"], { "@id": "lab:lab-one", "@annotation": { "rdfs:label": "to verify" } });
    assert.equal((await docGraph(page)).filter(n => n["@type"] === "rdf:Statement").length, 1, "no second statement node");
    await until(page, ([s, o]) => { const g = jsonldEditor.graph; const e = g.edges().find(x => g.source(x) === s && g.target(x) === o); return e && (g.getEdgeAttribute(e, "tags") || []).length === 2; }, [ada, one]);
    assert.deepEqual(await linkTags(page, ada, one), ["since 2019", "to verify"]);
    assert.equal(await page.evaluate(() => jsonldEditor.graph.order), 8, "neither form adds a node to the picture");

    // SPARQL reads both as statements.
    const found = await call(page, "run_sparql", {
        query: "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> SELECT ?s ?p ?o ?tag WHERE { ?st a rdf:Statement ; rdf:subject ?s ; rdf:predicate ?p ; rdf:object ?o ; rdfs:label ?tag } ORDER BY ?tag",
    });
    assert.equal(found.ok, true);
    assert.deepEqual(found.rows, [
        { s: "lab:ada", p: "lab:worksIn", o: "lab:lab-one", tag: "since 2019" },
        { s: "lab:ada", p: "lab:worksIn", o: "lab:lab-one", tag: "to verify" },
    ]);

    // The right-click menu removes either form.
    await settled(page);
    labels = await rightClick(page, await linkMiddle(page, ada, one));
    assert.ok(labels.includes("Remove the tag “to verify”"), `${labels}`);
    await menuClick(page, "Remove the tag “to verify”");
    await until(page, () => !JSON.stringify(jsonldEditor.state.doc).includes("@annotation"));
    assert.deepEqual((await docGraph(page)).find(n => n["@id"] === "lab:ada")["lab:worksIn"], { "@id": "lab:lab-one" });
    await until(page, ([s, o]) => { const g = jsonldEditor.graph; const e = g.edges().find(x => g.source(x) === s && g.target(x) === o); return e && (g.getEdgeAttribute(e, "tags") || []).length === 1; }, [ada, one]);
    await settled(page);
    await rightClick(page, await linkMiddle(page, ada, one));
    await menuClick(page, "Remove the tag “since 2019”");
    await until(page, () => !(jsonldEditor.state.doc["@graph"] || []).some(n => n["@type"] === "rdf:Statement"));
    await until(page, ([s, o]) => { const g = jsonldEditor.graph; const e = g.edges().find(x => g.source(x) === s && g.target(x) === o); return e && !(g.getEdgeAttribute(e, "tags") || []).length; }, [ada, one]);
    assert.deepEqual(await docGraph(page), JSON.parse(LABS)["@graph"], "the document is as it was before the tags");

    await t.test("quick_remove takes the tags and the tagged links of a removed node with it", async () => {
        assert.equal((await call(page, "tag_link", { from: "Ada", property: "works in", to: "Lab One", tag: "annotated" })).ok, true);
        await page.evaluate(() => jsonldEditor.app.getCanvas().setSetting("annotations", false));
        assert.equal((await call(page, "tag_link", { from: "Bob", property: "works in", to: "Lab Two", tag: "a statement" })).ok, true);
        assert.equal((await call(page, "quick_remove", { nodes: ["Lab One", "Lab Two"] })).ok, true);
        const graph = await docGraph(page);
        assert.deepEqual({
            linkToRemovedNode: graph.find(n => n["@id"] === "lab:ada")["lab:worksIn"] || null,
            statementsLeft: graph.filter(n => n["@type"] === "rdf:Statement").length,
        }, { linkToRemovedNode: null, statementsLeft: 0 });
    });
    noErrors(page);
});

// ── 4. What is put on the canvas ──

/** A place of the graph area with no node, link, drawing or text near it (page pixels). */
const freeSpot = (page, avoid = []) => page.evaluate(taken => {
    const g = jsonldEditor.graph;
    const canvas = jsonldEditor.app.getCanvas();
    const r = document.getElementById("graph-container").getBoundingClientRect();
    const nodes = g.nodes().map(id => jsonldEditor.sigma.graphToViewport({ x: g.getNodeAttribute(id, "x"), y: g.getNodeAttribute(id, "y") }));
    const items = canvas.items().filter(s => s.t === "text" || s.t === "media").map(s => jsonldEditor.sigma.graphToViewport({ x: s.x, y: s.y }));
    for (let y = 140; y < r.height - 260; y += 20) {
        for (let x = 160; x < r.width - 260; x += 20) {
            if (nodes.some(p => Math.hypot(p.x - x, p.y - y) < 70)) continue;
            if (items.some(p => x > p.x - 60 && x < p.x + 320 && y > p.y - 60 && y < p.y + 200)) continue;
            if (taken.some(p => Math.hypot(p.x - r.left - x, p.y - r.top - y) < 160)) continue;
            if (canvas.linkAt(x, y) || canvas.linkAt(x + 12, y) || canvas.linkAt(x, y + 12)) continue;
            const top = document.elementFromPoint(r.left + x, r.top + y);
            if (!top || !(top.id === "ink-layer" || document.getElementById("sigma-container").contains(top))) continue;
            return { x: Math.round(r.left + x), y: Math.round(r.top + y) };
        }
    }
    throw new Error("no free place on the canvas");
}, avoid);
/** Move the mouse from one place to another through whole pixels. */
const glide = async (page, from, to, steps = 8) => {
    for (let i = 1; i <= steps; i++) await page.mouse.move(Math.round(from.x + (to.x - from.x) * i / steps), Math.round(from.y + (to.y - from.y) * i / steps));
};
const drag = async (page, from, to, opts = {}) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down(opts);
    await glide(page, from, to);
    await page.mouse.up(opts);
};
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("canvas by hand: a text from the menu, a pen stroke, the lasso, dragging a text, the middle button", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const canvas = fn => page.evaluate(fn);

    // Right-click → Write text here…
    const spot = await freeSpot(page);
    const labels = await rightClick(page, spot);
    assert.ok(labels.includes("Write text here…"), `${labels}`);
    await menuClick(page, "Write text here…");
    await page.waitForSelector(".canvas-text-input");
    await until(page, () => document.activeElement === document.querySelector(".canvas-text-input"));
    await page.keyboard.type("check this lab");
    await page.keyboard.press("Enter");
    await until(page, () => jsonldEditor.app.getCanvas().texts().length === 1);
    assert.deepEqual(await canvas(() => jsonldEditor.app.getCanvas().texts()), ["check this lab"]);
    assert.equal(await page.$(".canvas-text-input"), null);
    const text = (await canvas(() => jsonldEditor.app.getCanvas().items()))[0];
    const textAt = await toScreen(page, text.x, text.y);
    assert.ok(Math.abs(textAt.x - spot.x) <= 2 && Math.abs(textAt.y - spot.y) <= 5, `the text is where the menu was opened: ${JSON.stringify(textAt)} vs ${JSON.stringify(spot)}`);
    assert.equal(JSON.stringify(await docGraph(page)), JSON.stringify(JSON.parse(LABS)["@graph"]), "a text is not part of the document");

    // Dragging the text moves it; the view stays where it is.
    const before = await camera(page);
    const grab = { x: textAt.x + 20, y: textAt.y + 9 };
    await drag(page, grab, { x: grab.x + 90, y: grab.y + 60 });
    const moved = (await canvas(() => jsonldEditor.app.getCanvas().items()))[0];
    const movedAt = await toScreen(page, moved.x, moved.y);
    assert.equal(moved.id, text.id);
    assert.equal(moved.text, "check this lab");
    assert.ok(Math.abs(movedAt.x - textAt.x - 90) <= 2 && Math.abs(movedAt.y - textAt.y - 60) <= 2, `the text moved with the mouse: ${JSON.stringify(textAt)} → ${JSON.stringify(movedAt)}`);
    assert.deepEqual(await camera(page), before, "dragging a text does not pan");

    // The same drag on an empty place pans (select tool), and the middle button pans whatever the tool.
    const empty = await freeSpot(page, [movedAt]);
    await page.click("#toggle-draw");
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().getTool()), "pen");
    await drag(page, empty, { x: empty.x + 70, y: empty.y + 40 }, { button: "middle" });
    const panned = await camera(page);
    assert.ok(panned.x < before.x && panned.y > before.y, `the middle button dragged the canvas: ${JSON.stringify(before)} → ${JSON.stringify(panned)}`);
    assert.equal(panned.ratio, before.ratio);
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().drawings()), 1, "the middle button did not draw");
    const follows = await toScreen(page, moved.x, moved.y);
    assert.ok(Math.abs(follows.x - movedAt.x - 70) <= 2 && Math.abs(follows.y - movedAt.y - 40) <= 2, "what is on the canvas moved with it");

    // The pen: a stroke kept in graph coordinates.
    const start = await freeSpot(page, [follows]);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(start.x + i * 6, start.y + (i % 2 ? 8 : 0));
    await page.mouse.up();
    await until(page, () => jsonldEditor.app.getCanvas().drawings() === 2);
    const stroke = (await canvas(() => jsonldEditor.app.getCanvas().items())).find(s => !s.t);
    assert.ok(stroke.pts.length >= 12, `the stroke has its points: ${stroke.pts.length / 2}`);
    const first = await toScreen(page, stroke.pts[0], stroke.pts[1]);
    const last = await toScreen(page, stroke.pts[stroke.pts.length - 2], stroke.pts[stroke.pts.length - 1]);
    assert.ok(Math.abs(first.x - start.x) <= 2 && Math.abs(first.y - start.y) <= 2 && Math.abs(last.x - start.x - 72) <= 2, "the stroke is where the mouse went");
    await page.keyboard.press("Escape");
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().getTool()), "select");

    // The lasso selects the nodes inside the line, and leaves no drawing.
    await page.evaluate(() => jsonldEditor.sigma.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }));
    await settled(page);
    await rightClick(page, await freeSpot(page));
    await menuClick(page, "Select by drawing");
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().getTool()), "lasso");
    const a = await onScreen(page, `${LAB}lab-one`);
    const b = await onScreen(page, `${LAB}lab-two`);
    const box = { x0: Math.min(a.x, b.x) - 28, y0: Math.min(a.y, b.y) - 28, x1: Math.max(a.x, b.x) + 28, y1: Math.max(a.y, b.y) + 28 };
    const expected = [];
    for (const id of Object.keys(await places(page))) { const p = await onScreen(page, id); if (p.x > box.x0 && p.x < box.x1 && p.y > box.y0 && p.y < box.y1) expected.push(id); }
    assert.ok(expected.includes(`${LAB}lab-one`) && expected.includes(`${LAB}lab-two`) && expected.length < 8);
    await page.mouse.move(box.x0, box.y0);
    await page.mouse.down();
    const corners = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1], [box.x0, box.y0 + 4]].map(([x, y]) => ({ x, y }));
    for (let i = 1; i < corners.length; i++) await glide(page, corners[i - 1], corners[i], 5);
    await page.mouse.up();
    await until(page, n => jsonldEditor.app.getSelectedNodes().length === n, expected.length);
    assert.deepEqual((await canvas(() => jsonldEditor.app.getSelectedNodes())).sort(), expected.sort());
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().drawings()), 2, "the lasso line is not kept");
    noErrors(page);
});

test("canvas by an agent: regions, nodes into a polygon, shapes, pictures, and taking them away", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const spread = ids => page.evaluate(list => {
        const g = jsonldEditor.graph;
        let d = 0;
        list.forEach(p => list.forEach(q => { d = Math.max(d, Math.hypot(g.getNodeAttribute(p, "x") - g.getNodeAttribute(q, "x"), g.getNodeAttribute(p, "y") - g.getNodeAttribute(q, "y"))); }));
        return d;
    }, ids);

    // draw_region: the nodes are gathered, the region is listed with them.
    const team = [`${LAB}ada`, `${LAB}lab-two`, `${LAB}Laboratory`];
    const wide = await spread(team);
    const region = await call(page, "draw_region", { label: "Core team", nodes: ["Ada", "lab:lab-two", `${LAB}Laboratory`, "Nobody"] });
    assert.equal(region.ok, true);
    assert.deepEqual([region.label, region.nodes, region.notOnGraph], ["Core team", ["lab:ada", "lab:lab-two", "lab:Laboratory"], ["Nobody"]]);
    assert.ok((await spread(team)) < wide / 2, `the nodes were pulled together: ${wide} → ${await spread(team)}`);
    let layout = await call(page, "get_canvas_layout");
    assert.deepEqual(layout.regions, [{ id: region.region, label: "Core team", by: null, nodes: ["lab:ada", "lab:lab-two", "lab:Laboratory"] }]);
    assert.equal(layout.totalNodes, 8);
    assert.ok(layout.nodes.every(n => n.x >= 0 && n.y >= 0 && n.x <= layout.width && n.y <= layout.height), "coordinates start at the bottom-left corner");

    // arrange_in_polygon: every node inside the shape, which is drawn too.
    const square = [[40, 40], [240, 40], [240, 200], [40, 200]];
    const arranged = await call(page, "arrange_in_polygon", { nodes: ["Ada", "Bob", "Cy", "Nobody"], polygon: square });
    assert.deepEqual([arranged.ok, arranged.placed, arranged.nodes, arranged.notOnGraph], [true, 3, ["lab:ada", "lab:bob", "lab:cy"], ["Nobody"]]);
    const outline = (await page.evaluate(() => jsonldEditor.app.getCanvas().items())).find(s => s.id === arranged.outline);
    assert.equal(outline.pts.length, 10, "the outline is the four corners, closed");
    assert.deepEqual((await page.evaluate(pts => jsonldEditor.app.getCanvas().nodesInside(pts), outline.pts)).sort(), PEOPLE, "the three researchers and nothing else are inside the shape");
    const where = await places(page);
    assert.equal(new Set(PEOPLE.map(id => where[id].join())).size, 3, "each has its own place");
    assert.equal((await call(page, "arrange_in_polygon", { nodes: ["Ada"], polygon: [[0, 0], [1, 1]] })).ok, false);

    // draw_on_canvas: the four shapes; one that names nothing is skipped.
    const drawn = await call(page, "draw_on_canvas", {
        colour: "#e11d48",
        shapes: [
            { type: "circle", around: ["Ada", "Bob"] },
            { type: "arrow", from: "Ada", to: "Lab One" },
            { type: "underline", node: "Lab Two" },
            { type: "path", points: [[0, 0], [30, 10], [60, 0]] },
            { type: "arrow", from: "Ada", to: "Nobody" },
        ],
    });
    assert.equal(drawn.ok, true);
    assert.deepEqual(drawn.drawn.map(d => d.type), ["circle", "arrow", "underline", "path"]);
    assert.equal(drawn.skipped.length, 1);
    assert.match(drawn.skipped[0], /^shape 5 \(arrow\)/);
    const items = await page.evaluate(() => jsonldEditor.app.getCanvas().items());
    const circle = items.find(s => s.id === drawn.drawn[0].item);
    assert.equal(circle.c, "#e11d48");
    const around = await page.evaluate(pts => jsonldEditor.app.getCanvas().nodesInside(pts), circle.pts);
    assert.ok(around.includes(`${LAB}ada`) && around.includes(`${LAB}bob`), "the circle goes around its nodes");
    layout = await call(page, "get_canvas_layout");
    assert.equal(layout.drawings.length, 5, "the outline and the four shapes are read back as drawings");
    assert.ok(layout.drawings.find(d => d.id === circle.id).nodesInsideBox.includes("lab:ada"));

    // add_canvas_media: a data: PNG is shown; javascript: (and plain http:) is refused.
    const picture = await call(page, "add_canvas_media", { url: PNG, near: "Ada", caption: "a pixel" });
    assert.equal(picture.ok, true);
    await page.waitForSelector("#media-layer figure.canvas-media img");
    assert.equal(await page.$eval("#media-layer figure.canvas-media img", i => i.src), PNG);
    assert.equal(await page.$eval("#media-layer figure.canvas-media figcaption", c => c.textContent), "a pixel");
    for (const url of ["javascript:alert(1)", "http://example.org/a.png", "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="]) {
        const refused = await call(page, "add_canvas_media", { url });
        assert.equal(refused.ok, false, `${url} is refused`);
    }
    assert.equal(await page.$$eval("#media-layer figure.canvas-media", f => f.length), 1);
    layout = await call(page, "get_canvas_layout");
    assert.deepEqual(layout.media.map(m => [m.id, m.kind, m.caption, m.source]), [[picture.item, "image", "a pixel", "(uploaded file)"]]);

    // A note, read back with the node it is next to.
    const note = await call(page, "add_canvas_note", { near: "Lab One", text: "is this the wet lab?" });
    assert.equal(note.ok, true);
    layout = await call(page, "get_canvas_layout");
    assert.deepEqual(layout.texts.map(x => [x.id, x.text, x.nearestNode.id]), [[note.note, "is this the wet lab?", "lab:lab-one"]]);

    // remove_canvas_item / remove_region: one thing at a time, by id.
    assert.deepEqual(await call(page, "remove_canvas_item", { item: picture.item }), { ok: true, removed: picture.item });
    await until(page, () => !document.querySelector("#media-layer figure.canvas-media"));
    assert.equal((await call(page, "remove_canvas_item", { item: picture.item })).ok, false, "it is gone");
    assert.equal((await call(page, "remove_canvas_item", { item: circle.id })).ok, true);
    assert.equal((await call(page, "remove_region", { region: region.region })).ok, true);
    layout = await call(page, "get_canvas_layout");
    assert.deepEqual([layout.regions.length, layout.media.length, layout.drawings.length, layout.texts.length], [0, 0, 4, 1]);
    assert.equal(JSON.stringify(await docGraph(page)), JSON.stringify(JSON.parse(LABS)["@graph"]), "nothing of this is in the document");
    noErrors(page);
});

// ── 5. Saved views ──

test("saved views: two arrangements by name, applied, kept over a reload, deleted", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const saveAs = async name => {
        if (!(await page.$eval("#layout-menu", m => m.classList.contains("visible")))) await page.click("#layout-toggle");
        await page.waitForSelector("#layout-menu.visible #saved-views .saved-view-new input");
        await page.$eval("#saved-views .saved-view-new input", i => { i.value = ""; });
        await page.type("#saved-views .saved-view-new input", name);
        await page.click("#saved-views .saved-view-new button[type=submit]");
        await until(page, n => [...document.querySelectorAll("#saved-views .saved-view-name")].some(b => b.textContent === n), name);
    };
    const applyByClick = async name => {
        if (!(await page.$eval("#layout-menu", m => m.classList.contains("visible")))) await page.click("#layout-toggle");
        await page.waitForSelector("#layout-menu.visible #saved-views .saved-view-name");
        const at = await page.evaluate(n => {
            const b = [...document.querySelectorAll("#saved-views .saved-view-name")].find(x => x.textContent === n);
            b.scrollIntoView({ block: "center" });
            const r = b.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }, name);
        await page.mouse.click(at.x, at.y);
    };
    const placedAs = (want, ms) => until(page, w => Object.keys(w).every(id => {
        const a = jsonldEditor.graph.getNodeAttributes(id);
        return Math.abs(a.x - w[id][0]) < 0.11 && Math.abs(a.y - w[id][1]) < 0.11;
    }), want, ms);

    const byClass = await places(page);
    await saveAs("By class");
    await layoutMenu(page, ".layout-menu-item[data-layout=grid]");
    await until(page, () => jsonldEditor.app.getLayout() === "grid");
    await settled(page);
    // One node moved by hand, so the view is not just a layout's name.
    await page.evaluate(id => { jsonldEditor.graph.setNodeAttribute(id, "x", 777); jsonldEditor.graph.setNodeAttribute(id, "y", -333); }, `${LAB}ada`);
    const grid = await places(page);
    assert.notDeepEqual(grid, byClass);
    assert.deepEqual(grid[`${LAB}ada`], [777, -333]);
    await saveAs("Grid");
    assert.deepEqual(await page.$$eval("#saved-views .saved-view-name", els => els.map(e => e.textContent)), ["Grid", "By class"]);

    await applyByClick("By class");
    await placedAs(byClass);
    await settled(page);
    assert.deepEqual(await places(page), byClass);
    await applyByClick("Grid");
    await placedAs(grid);
    await settled(page);

    // An agent sees and uses the same views.
    const listed = await call(page, "saved_views", { action: "list" });
    assert.deepEqual(listed.views.map(v => [v.name, v.view, v.layout, v.nodes]), [["Grid", "instances", "grid", 8], ["By class", "instances", "areas", 8]]);
    assert.deepEqual(await call(page, "saved_views", { action: "apply", name: "by class" }), { ok: true, applied: "by class" });
    await placedAs(byClass);
    assert.equal((await call(page, "saved_views", { action: "apply", name: "Nope" })).ok, false);

    // A reload: the document comes back from the autosave, and its views with it.
    await until(page, () => { try { return JSON.parse(localStorage.getItem("jsonld-editor:autosave")).name === "labs.jsonld"; } catch (_) { return false; } });
    await page.reload({ waitUntil: "domcontentloaded" });
    await booted(page);
    assert.equal(await page.evaluate(() => jsonldEditor.app.getFileName()), "labs.jsonld");
    assert.deepEqual((await call(page, "saved_views", { action: "list" })).views.map(v => v.name), ["Grid", "By class"]);
    assert.notDeepEqual((await places(page))[`${LAB}ada`], [777, -333]);
    await applyByClick("Grid");
    await placedAs(grid);
    await settled(page);

    // Delete with ✕; the other stays.
    await page.evaluate(() => { const row = [...document.querySelectorAll("#saved-views .saved-view")].find(r => r.querySelector(".saved-view-name").textContent === "Grid"); row.querySelector(".saved-view-del").click(); });
    await until(page, () => document.querySelectorAll("#saved-views .saved-view-name").length === 1);
    assert.deepEqual((await call(page, "saved_views", { action: "list" })).views.map(v => v.name), ["By class"]);
    assert.equal((await call(page, "saved_views", { action: "apply", name: "Grid" })).ok, false);
    // Another document has its own (none).
    await load(page, LABS, "other.jsonld");
    assert.deepEqual((await call(page, "saved_views", { action: "list" })).views, []);
    noErrors(page);
});

// ── 6. Named graphs ──

const EXO = "https://example.org/";
const TWO_GRAPHS = JSON.stringify({
    "@context": { ex: EXO },
    "@graph": [
        { "@id": "ex:g1", "@graph": [{ "@id": "ex:a", "@type": "ex:T", "ex:p": { "@id": "ex:b" } }, { "@id": "ex:b", "@type": "ex:T" }] },
        { "@id": "ex:g2", "@graph": [{ "@id": "ex:c", "@type": "ex:U", "ex:p": { "@id": "ex:a" } }, { "@id": "ex:d", "@type": "ex:U" }, { "@id": "ex:e", "@type": "ex:U" }] },
        { "@id": "ex:f", "@type": "ex:V", "ex:p": { "@id": "ex:c" } },
    ],
}, null, 2);
const TRIG = `@prefix ex: <${EXO}> .
ex:g1 { ex:a a ex:T ; ex:p ex:b . ex:b a ex:T . }
ex:g2 { ex:c a ex:U . }
ex:f a ex:V .
`;

test("named graphs: the sidebar section with its counts, hiding a graph, TriG keeps the graphs, none without them", { skip: SKIP }, async t => {
    const page = await editor(t);
    const section = () => page.evaluate(() => ({
        shown: !document.getElementById("named-graphs-section").hidden,
        rows: [...document.querySelectorAll("#named-graphs .named-graph-item")].map(r => [r.querySelector(".named-graph-label").textContent, Number(r.querySelector(".filter-count").textContent), r.querySelector("input").checked]),
    }));
    const hidden = () => page.evaluate(() => jsonldEditor.graph.nodes().filter(id => jsonldEditor.graph.getNodeAttribute(id, "hidden")).sort());
    assert.deepEqual(await section(), { shown: false, rows: [] }, "the sample has no named graphs: no section");
    assert.deepEqual(await page.evaluate(() => jsonldEditor.app.namedGraphs()), []);

    await load(page, TWO_GRAPHS, "graphs.jsonld");
    assert.deepEqual(await section(), { shown: true, rows: [["default graph", 1, true], ["ex:g1", 2, true], ["ex:g2", 3, true]] });
    assert.deepEqual(await page.evaluate(() => jsonldEditor.app.namedGraphs()), [
        { id: null, label: "default graph", nodes: 1, visible: true },
        { id: `${EXO}g1`, label: "ex:g1", nodes: 2, visible: true },
        { id: `${EXO}g2`, label: "ex:g2", nodes: 3, visible: true },
    ]);
    assert.deepEqual(await page.evaluate(id => jsonldEditor.app.nodeGraphs(id), `${EXO}c`), [`${EXO}g2`]);
    assert.deepEqual(await hidden(), []);

    // The checkbox hides the graph's nodes (a view filter: the document is untouched) and shows them again.
    await page.click(`#named-graphs input[data-graph="${EXO}g2"]`);
    await until(page, () => jsonldEditor.graph.getNodeAttribute("https://example.org/c", "hidden"));
    assert.deepEqual(await hidden(), ["c", "d", "e"].map(n => EXO + n));
    assert.deepEqual((await section()).rows[2], ["ex:g2", 3, false]);
    assert.equal(await page.evaluate(() => jsonldEditor.state.text), TWO_GRAPHS, "hiding is not an edit");
    await page.click(`#named-graphs input[data-graph="${EXO}g2"]`);
    await until(page, () => !jsonldEditor.graph.getNodeAttribute("https://example.org/c", "hidden"));
    assert.deepEqual(await hidden(), []);

    // The details of a node name its graph.
    await page.evaluate(id => jsonldEditor.app.selectNode(id), `${EXO}a`);
    await page.waitForSelector(".named-graph-detail .named-graph-chip");
    assert.equal(await page.$eval(".named-graph-detail .named-graph-chip", c => c.textContent), "ex:g1");

    // SPARQL reaches a named graph with GRAPH; a plain pattern reads the default graph only.
    const inGraphs = await call(page, "run_sparql", { query: `SELECT ?g (COUNT(?s) AS ?n) WHERE { GRAPH ?g { ?s a ?t } } GROUP BY ?g ORDER BY ?g` });
    assert.deepEqual(inGraphs.rows, [{ g: "ex:g1", n: "2" }, { g: "ex:g2", n: "3" }]);
    const plain = await call(page, "run_sparql", { query: "SELECT ?s WHERE { ?s a ?t }" });
    assert.deepEqual(plain.rows, [{ s: "ex:f" }]);

    // TriG: both graphs are kept.
    await page.evaluate(x => jsonldEditor.app.io.importRdf(x, "trig", "x.trig"), TRIG);
    await until(page, () => jsonldEditor.app.getFileName() === "x.jsonld" && jsonldEditor.graph.order === 4);
    const graphs = await page.evaluate(() => jsonldEditor.app.namedGraphs());
    assert.deepEqual(graphs.map(g => [g.id, g.nodes]), [[null, 1], [`${EXO}g1`, 2], [`${EXO}g2`, 1]]);
    assert.deepEqual((await section()).rows.map(r => r[1]), [1, 2, 1]);
    const doc = await page.evaluate(() => jsonldEditor.state.doc);
    const g1 = doc["@graph"].find(n => n["@graph"] && expand(doc, n["@id"]) === `${EXO}g1`);
    assert.deepEqual(g1["@graph"].map(n => expand(doc, n["@id"])).sort(), [`${EXO}a`, `${EXO}b`]);
    assert.deepEqual(await page.evaluate(id => jsonldEditor.app.namedGraphNodes(id), `${EXO}g2`), [`${EXO}c`]);

    // A document without named graphs: the section goes.
    await load(page, LABS, "labs.jsonld");
    assert.deepEqual(await section(), { shown: false, rows: [] });

    await t.test("a graph hidden in one document is shown again in the next document that has a graph of that name", async () => {
        await load(page, TWO_GRAPHS, "graphs.jsonld");
        await page.click(`#named-graphs input[data-graph="${EXO}g2"]`);
        await until(page, () => jsonldEditor.graph.getNodeAttribute("https://example.org/c", "hidden"));
        await load(page, TWO_GRAPHS.replace('"ex:d"', '"ex:d2"'), "another.jsonld");
        assert.deepEqual(await hidden(), [], "a document that was just opened shows all of its nodes");
    });
    noErrors(page);
});
/** Expand a compact IRI with the document's own prefixes (enough for the generated contexts). */
function expand(doc, id) {
    const m = /^([^:]+):(.*)$/.exec(id);
    return m && doc["@context"][m[1]] ? doc["@context"][m[1]] + m[2] : id;
}

// ── 7. Opening part of a graph ──

test("part of a graph: a .rete file opens through a CONSTRUCT, more is added as one edit, a SELECT is refused", { skip: SKIP }, async t => {
    const page = await editor(t);
    // The .rete bytes are built in the page and given to the page's own file input.
    const size = await page.evaluate(async text => {
        const out = await jsonldEditor.Rete.exportDocument(text, "rete", {});
        const file = new File([out.data], "labs.rete", { type: "application/octet-stream" });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.getElementById("file-open-input");
        input.files = dt.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return out.data.length;
    }, LABS);
    assert.ok(size > 500, `the .rete file has ${size} bytes`);
    await page.waitForSelector("#source-overlay .source-query");
    assert.equal(await page.$eval("#source-overlay h2", h => h.textContent), "Open labs.rete");
    assert.match(await page.$eval("#source-overlay .modal-subtitle", p => p.textContent), /^labs\.rete: 19 triples\./);
    const chips = await page.$$eval("#source-overlay .source-chips button", bs => bs.map(b => b.textContent));
    assert.ok(chips.includes("Researcher · 3") && chips.includes("Laboratory · 2") && chips.includes("Everything"), `${chips}`);
    assert.equal(await page.evaluate(() => jsonldEditor.app.getFileName()), "sample.jsonld", "nothing is opened before the choice");
    const chip = label => page.evaluate(l => [...document.querySelectorAll("#source-overlay .source-chips button")].find(b => b.textContent === l).click(), label);
    const described = () => page.evaluate(() => [...jsonldEditor.state.model.nodes.values()].filter(n => n.definitions > 0).map(n => n.id).sort());

    // One class only.
    await chip("Researcher · 3");
    assert.match(await page.$eval("#source-overlay .source-query", q => q.value), /WHERE \{ \?s a <https:\/\/example\.org\/labs#Researcher> ; \?p \?o \}/);
    await page.click("#source-open");
    await until(page, () => !document.getElementById("source-overlay") && jsonldEditor.app.getFileName() === "labs.jsonld");
    const openedAt = Date.now();
    assert.deepEqual(await described(), PEOPLE);
    await settled(page);

    // Open ▾ → Add from a graph: the same graph is still at hand.
    await page.click("[data-menu=menu-open]");
    await page.waitForSelector("#menu-open.open [data-action=enrich]");
    await page.click("#menu-open [data-action=enrich]");
    await page.waitForSelector("#source-overlay .source-query");
    assert.equal(await page.$eval("#source-overlay h2", h => h.textContent), "Add from a graph");

    // A SELECT brings nothing: it is refused with a message, and the dialog stays.
    await page.$eval("#source-overlay .source-query", q => { q.value = "SELECT ?s WHERE { ?s ?p ?o }"; });
    await page.click("#source-add");
    await until(page, () => document.querySelector("#source-overlay .source-status.error"));
    assert.equal(await page.$eval("#source-overlay .source-status", p => p.textContent), "Could not run it: write a CONSTRUCT query: it returns the triples to bring");
    assert.deepEqual(await described(), PEOPLE);

    // What is here already is not added twice.
    await chip("Researcher · 3");
    await page.click("#source-add");
    await until(page, () => /^Nothing new/.test(document.querySelector("#source-overlay .source-status").textContent));

    // The laboratories are added as one edit: one undo takes them out again.
    // (An edit made within 1.25 s of opening a document becomes one undo step with the opening — see the
    // todo test "a new document and the first edit…" — so the addition comes later than that, as a person's does.)
    await sleep(1300 - Math.min(1300, Date.now() - openedAt));
    await chip("Laboratory · 2");
    await page.click("#source-add");
    await until(page, () => !document.getElementById("source-overlay"));
    await until(page, () => [...jsonldEditor.state.model.nodes.values()].filter(n => n.definitions > 0).length === 5);
    assert.deepEqual(await described(), PEOPLE.concat([`${LAB}lab-one`, `${LAB}lab-two`]).sort());
    const labOne = await page.evaluate(id => { const n = jsonldEditor.state.model.nodes.get(id); return { types: n.types, label: (n.props.get("http://www.w3.org/2000/01/rdf-schema#label") || []).map(v => v.value) }; }, `${LAB}lab-one`);
    assert.deepEqual(labOne, { types: [`${LAB}Laboratory`], label: ["Lab One"] });
    await page.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.undo());
    await until(page, () => [...jsonldEditor.state.model.nodes.values()].filter(n => n.definitions > 0).length === 3);
    assert.deepEqual(await described(), PEOPLE);
    noErrors(page);
});

// ── 8. Settings and the panel lock ──

test("settings: the dialog from ⚙ with its groups, the grid and the minimap follow their switches", { skip: SKIP }, async t => {
    const page = await editor(t);
    const grid = () => page.$eval("#sigma-container", e => /linear-gradient/.test(e.style.backgroundImage));
    const minimap = () => page.$eval("#graph-minimap", e => !e.hidden && e.getBoundingClientRect().width > 0);
    const flip = title => page.evaluate(x => {
        const row = [...document.querySelectorAll("#settings-overlay .welcome-setting")].find(r => r.querySelector("strong").textContent === x);
        row.querySelector("input").click();
    }, title);
    const checked = title => page.evaluate(x => [...document.querySelectorAll("#settings-overlay .welcome-setting")].find(r => r.querySelector("strong").textContent === x).querySelector("input").checked, title);
    assert.equal(await grid(), true);
    assert.equal(await minimap(), true);

    await page.click("#settings-btn");
    await page.waitForSelector("#settings-overlay .welcome-setting");
    const groups = await page.$$eval("#settings-overlay .settings-group", gs => gs.map(g => [g.querySelector(".settings-group-title").textContent, g.querySelectorAll(".welcome-setting").length]));
    assert.deepEqual(groups.map(g => g[0]), ["Graph", "Canvas and collaboration", "Editor", "Agents", "General"]);
    assert.ok(groups.every(g => g[1] >= 2), `every group has its rows: ${JSON.stringify(groups)}`);
    assert.equal(await checked("Grid behind the graph"), true);

    await flip("Grid behind the graph");
    await until(page, () => document.getElementById("sigma-container").style.backgroundImage === "");
    assert.equal(await page.evaluate(() => jsonldEditor.app.getCanvas().settings().grid), false);
    await flip("Minimap");
    await until(page, () => document.getElementById("graph-minimap").hidden);
    await flip("Grid behind the graph");
    await until(page, () => /linear-gradient/.test(document.getElementById("sigma-container").style.backgroundImage));
    await flip("Minimap");
    await until(page, () => !document.getElementById("graph-minimap").hidden);

    // Curved and square exclude each other, and each row shows what is true.
    await flip("Square links");
    await until(page, () => jsonldEditor.app.getCanvas().settings().square);
    await flip("Curved links");
    await until(page, () => jsonldEditor.app.getCanvas().settings().curved && !jsonldEditor.app.getCanvas().settings().square);
    await until(page, () => { const row = t => [...document.querySelectorAll("#settings-overlay .welcome-setting")].find(r => r.querySelector("strong").textContent === t).querySelector("input").checked; return row("Curved links") && !row("Square links"); });
    await flip("Curved links");

    // The box at the top finds a setting by a word.
    await page.type("#settings-filter", "minimap");
    const shown = await page.$$eval("#settings-overlay .welcome-setting", rows => rows.filter(r => !r.hidden && !r.closest(".settings-group").hidden).map(r => r.querySelector("strong").textContent));
    assert.deepEqual(shown, ["Minimap"]);
    await page.$eval("#settings-filter", i => { i.value = "no such switch"; i.dispatchEvent(new Event("input")); });
    assert.equal(await page.$eval("#settings-overlay .settings-none", p => p.hidden), false);

    // The choices are kept in this browser.
    await page.$eval("#settings-filter", i => { i.value = ""; i.dispatchEvent(new Event("input")); });
    await flip("Minimap");
    await page.evaluate(() => [...document.querySelectorAll("#settings-overlay .wb-actions button")].find(b => b.textContent === "Done").click());
    assert.equal(await page.$("#settings-overlay"), null);
    await page.reload({ waitUntil: "domcontentloaded" });
    await booted(page);
    await until(page, () => document.getElementById("graph-minimap").hidden);
    assert.equal(await grid(), true);
    noErrors(page);
});

test("panel lock: a closed panel stays closed for a script, and opens for the person", { skip: SKIP }, async t => {
    const page = await editor(t);
    const closed = id => page.$eval(`#${id}`, e => e.classList.contains("collapsed"));
    assert.deepEqual([await closed("jsonld-editor-wrapper"), await closed("workbench-wrapper")], [true, true]);

    await page.click(".panel-lock.on-right");
    assert.equal(await page.evaluate(() => PanelLock.isLocked() && document.body.classList.contains("panels-locked")), true);
    assert.deepEqual(await page.$$eval(".panel-lock", bs => bs.map(b => [b.textContent, b.getAttribute("aria-pressed")])), [["🔒", "true"], ["🔒", "true"]]);

    // Locked: the same script calls leave the panels closed…
    await page.evaluate(() => { jsonldEditor.app.findTerms({ query: "creator" }); jsonldEditor.app.setEditorSection("sparql"); });
    await sleep(150);
    assert.deepEqual([await closed("jsonld-editor-wrapper"), await closed("workbench-wrapper")], [true, true], "nothing popped open");
    // …and so does an agent's call that would show its work in the source.
    await page.evaluate(() => jsonldEditor.agents.setSetting("follow", true));
    const made = await call(page, "create_class", { label: "Locked class" });
    assert.equal(made.ok, true);
    assert.deepEqual([await closed("jsonld-editor-wrapper"), await closed("workbench-wrapper")], [true, true], "the agent's edit did not open a panel");

    // …but the person's own click on the expander opens it, and it stays open.
    await page.click("#jsonld-editor-toggle");
    await until(page, () => !document.getElementById("jsonld-editor-wrapper").classList.contains("collapsed"));
    await sleep(1000);                        // longer than the lock's memory of the click
    assert.equal(await closed("jsonld-editor-wrapper"), false);
    assert.equal(await closed("workbench-wrapper"), true);

    // The lock is remembered, and lifted with the same button.
    assert.equal(await page.evaluate(() => localStorage.getItem("jsonld-editor:panels-locked")), "1");
    await page.click(".panel-lock.on-left");
    assert.equal(await page.evaluate(() => PanelLock.isLocked()), false);
    await page.evaluate(() => jsonldEditor.app.findTerms({ query: "creator" }));
    await until(page, () => !document.getElementById("workbench-wrapper").classList.contains("collapsed"));
    noErrors(page);
});

// ── 9. Fewer labels when zoomed out ──

test("zoomed out: the type badges go first, then link labels and small labels; zooming in brings them back", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const zoom = async ratio => {
        await page.evaluate(r => jsonldEditor.sigma.getCamera().setState({ x: 0.5, y: 0.5, angle: 0, ratio: r }), ratio);
        await until(page, r => Math.abs(jsonldEditor.sigma.getCamera().getState().ratio - r) < 1e-6, ratio);
        // Two frames: the detail is worked out while a frame is drawn.
        await page.evaluate(() => new Promise(r => { jsonldEditor.sigma.refresh(); requestAnimationFrame(() => requestAnimationFrame(r)); }));
        return page.evaluate(() => ({ level: GraphDetail.level, pills: !GraphDetail.hideTypePills, labelsFrom: jsonldEditor.sigma.getSetting("labelRenderedSizeThreshold"), linkLabels: jsonldEditor.sigma.getSetting("renderEdgeLabels") }));
    };
    // With the class areas drawn, each area names its class: the badges are off at any zoom.
    assert.equal((await zoom(1)).pills, false);
    await page.evaluate(() => jsonldEditor.app.getCanvas().setSetting("areas", false));

    assert.deepEqual(await zoom(1), { level: 0, pills: true, labelsFrom: 0, linkLabels: true });
    assert.deepEqual(await zoom(1.8), { level: 1, pills: false, labelsFrom: 5, linkLabels: false });
    assert.deepEqual(await zoom(3), { level: 2, pills: false, labelsFrom: 9, linkLabels: false });
    assert.deepEqual(await zoom(1), { level: 0, pills: true, labelsFrom: 0, linkLabels: true });

    // The switch "Fewer labels when zoomed out" off: everything stays at any zoom.
    await page.evaluate(() => jsonldEditor.app.getCanvas().setSetting("detail", false));
    assert.deepEqual(await zoom(3), { level: 0, pills: true, labelsFrom: 0, linkLabels: true });
    noErrors(page);
});

// ── 10. SPARQL Format ──

test("SPARQL Format: a one-line query is laid out over lines; formatting twice changes nothing; broken input is left alone", { skip: SKIP }, async t => {
    const page = await editor(t);
    await page.evaluate(() => jsonldEditor.app.setEditorSection("sparql"));
    await page.waitForSelector("#sparql-format-btn");
    const oneLine = "prefix schema: <http://schema.org/> select distinct ?p ?name (count(?c) as ?n) where { ?p a schema:Person ; schema:name ?name . optional { ?p <http://example.org/has> ?c } filter(?name != \"x y\") } group by ?p ?name order by desc(?n) limit 5";
    await page.evaluate(q => jsonldEditor.app.tools.editors().sparql.setValue(q), oneLine);
    await page.evaluate(() => document.getElementById("sparql-format-btn").scrollIntoView());
    // The editor panel slides open: a click sent while it moves lands beside the button.
    await page.waitForFunction(() => {
        const b = document.getElementById("sparql-format-btn").getBoundingClientRect();
        const now = Math.round(b.left) + "," + Math.round(b.top);
        const same = window.__formatBtnAt === now;
        window.__formatBtnAt = now;
        return same && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === document.getElementById("sparql-format-btn");
    }, { polling: 120 });
    await page.click("#sparql-format-btn");
    const formatted = await page.evaluate(() => jsonldEditor.app.tools.editors().sparql.getValue());
    assert.equal(formatted, [
        "PREFIX schema: <http://schema.org/>",
        "",
        "SELECT DISTINCT ?p ?name (COUNT(?c) AS ?n)",
        "WHERE {",
        "  ?p a schema:Person ;",
        "    schema:name ?name .",
        "  OPTIONAL {",
        "    ?p <http://example.org/has> ?c",
        "  }",
        "  FILTER (?name != \"x y\")",
        "}",
        "GROUP BY ?p ?name",
        "ORDER BY DESC(?n)",
        "LIMIT 5",
        "",
    ].join("\n"));
    // A second press leaves it as it is.
    await page.click("#sparql-format-btn");
    assert.equal(await page.evaluate(() => jsonldEditor.app.tools.editors().sparql.getValue()), formatted);

    const checks = await page.evaluate(() => {
        const queries = [
            "select * where { ?s ?p ?o }",
            "PREFIX ex: <https://example.org/> CONSTRUCT { ?s ex:p ?o } WHERE { ?s ex:q ?o . FILTER(STRLEN(STR(?o)) > 3) }",
            "ASK { <https://example.org/a> ?p \"a { b } c\"@en }",
            "SELECT ?g ?s WHERE { GRAPH ?g { ?s a ?t } { ?s ?p 1 } UNION { ?s ?p 2 } } # the end",
            "INSERT DATA { <a:b> <c:d> 'e' }",
        ];
        const broken = ["SELECT * WHERE { ?s ?p ?o", "SELECT * WHERE { ?s ?p \"open }", "SELECT (COUNT(?s) AS ?n WHERE { ?s ?p ?o }", ""];
        return {
            stable: queries.map(q => { const once = prettySparql(q); return [once !== q && once.includes("\n"), prettySparql(once) === once, once.replace(/\s+/g, "").toLowerCase() === q.replace(/\s+/g, "").toLowerCase()]; }),
            broken: broken.map(q => prettySparql(q) === q),
        };
    });
    assert.deepEqual(checks.stable, [[true, true, true], [true, true, true], [true, true, true], [true, true, true], [true, true, true]], "laid out, the same when formatted again, and only white space and case changed");
    assert.deepEqual(checks.broken, [true, true, true, true], "a query that cannot be read is returned unchanged");

    // The formatted query still runs.
    const rows = await call(page, "run_sparql", { query: formatted });
    assert.equal(rows.ok, true);
    assert.equal(rows.rows.length, 5);
    noErrors(page);
});

// ── 11. The box diagram ──

test("box diagram: the grid behind it, its own minimap that moves the view, the network's minimap back on leaving", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const shown = id => page.$eval(`#${id}`, e => !e.hidden && e.getBoundingClientRect().width > 0);
    const view = () => page.$eval("#diagram-svg", svg => { const g = svg.querySelector("g.d-viewport"); return g ? g.getAttribute("transform") : null; });
    assert.deepEqual([await shown("graph-minimap"), await shown("diagram-minimap")], [true, false]);

    await page.click("#toggle-diagram");
    await until(page, () => jsonldEditor.app.isDiagram() && !document.getElementById("diagram-container").classList.contains("hidden"));
    await until(page, () => /linear-gradient/.test(document.getElementById("diagram-container").style.backgroundImage) && !document.getElementById("diagram-minimap").hidden);
    assert.equal((await page.$eval("#diagram-container", c => c.style.backgroundImage)).match(/linear-gradient/g).length, 4, "major and minor lines, both ways");
    assert.equal(await shown("diagram-minimap"), true);
    await until(page, () => document.getElementById("graph-minimap").hidden);      // one minimap at a time
    assert.equal(await page.$$eval("#diagram-svg .d-node", n => n.length), 8, "one card per node");

    // A click in the minimap puts that place of the diagram in the middle of the screen.
    await sleep(120);
    const before = await view();
    const map = await page.$eval("#diagram-minimap", m => { const r = m.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    await page.mouse.click(Math.round(map.x + map.w * 0.8), Math.round(map.y + map.h * 0.75));
    await until(page, b => { const g = document.querySelector("#diagram-svg g.d-viewport"); return g && g.getAttribute("transform") !== b; }, before);
    const there = await view();
    await page.mouse.click(Math.round(map.x + map.w * 0.2), Math.round(map.y + map.h * 0.25));
    await until(page, b => document.querySelector("#diagram-svg g.d-viewport").getAttribute("transform") !== b, there);
    const tx = s => Number(/translate\(([-\d.e]+),([-\d.e]+)\)/.exec(s)[1]);
    assert.ok(tx(await view()) > tx(there), "a click further left in the minimap moves the diagram to the right");

    // The grid follows the Settings switch here too.
    await page.evaluate(() => jsonldEditor.app.getCanvas().setSetting("grid", false));
    await sleep(850);                          // the diagram reads the switch at most every 0.8 s
    await page.mouse.click(Math.round(map.x + map.w * 0.5), Math.round(map.y + map.h * 0.5));
    await until(page, () => document.getElementById("diagram-container").style.backgroundImage === "");

    // Back to the network: its minimap again.
    await page.click("#toggle-diagram");
    await until(page, () => !jsonldEditor.app.isDiagram());
    await until(page, () => { const m = document.getElementById("graph-minimap"); return !m.hidden && m.getBoundingClientRect().width > 0; });
    assert.equal(await shown("diagram-minimap"), false);
    noErrors(page);
});

// ── 12. The agent as a person ──

test("the agent on the graph: marks on what it added and changed, the chip's count, a new document is not a removal", { skip: SKIP }, async t => {
    const page = await editor(t);
    await load(page, LABS, "labs.jsonld");
    const marks = () => page.evaluate(() => jsonldEditor.app.getCanvas().agentMarks());
    const chip = () => page.evaluate(() => { const c = document.getElementById("agent-chip"); return c && !c.hidden ? c.querySelector(".agent-chip-text").textContent : null; });
    assert.deepEqual(await marks(), {});
    assert.equal(await chip(), null, "no chip before the agent has done anything");

    // Reading leaves no mark.
    await call(page, "get_document_overview");
    assert.deepEqual(await marks(), {});

    const added = await call(page, "quick_add", { classes: ["Instrument"], instances: [{ label: "Scope", type: "Instrument" }] });
    assert.equal(added.ok, true);
    assert.deepEqual(await marks(), { [`${LAB}Instrument`]: "added", [`${LAB}scope`]: "added" });
    assert.equal(await chip(), "Agent · 2 added");

    // A change to a node that was there: dashed ring, counted apart. A change to its own node stays "added".
    assert.equal((await call(page, "set_property", { node: "lab:ada", property: "rdfs:comment", value: "The first" })).ok, true);
    assert.equal((await call(page, "set_property", { node: "lab:scope", property: "rdfs:comment", value: "A microscope" })).ok, true);
    assert.deepEqual(await marks(), { [`${LAB}Instrument`]: "added", [`${LAB}scope`]: "added", [`${LAB}ada`]: "changed" });
    assert.equal(await chip(), "Agent · 2 added, 1 changed");

    // Removing: its own node just loses its mark; someone else's node counts as removed.
    assert.equal((await call(page, "quick_remove", { nodes: ["Scope", "Bob"] })).ok, true);
    assert.deepEqual(await marks(), { [`${LAB}Instrument`]: "added", [`${LAB}ada`]: "changed" });
    assert.equal(await chip(), "Agent · 1 added, 1 changed, 1 removed");

    // The marks are drawn: violet rings on the ink layer.
    const violet = await page.evaluate(() => {
        const c = document.getElementById("ink-layer");
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 100 && Math.abs(d[i] - 124) < 40 && Math.abs(d[i + 1] - 58) < 40 && Math.abs(d[i + 2] - 237) < 40) n += 1;
        return n;
    });
    assert.ok(violet > 50, `violet pixels on the canvas: ${violet}`);

    // Edits switched off: the agent is told, nothing changes.
    await page.evaluate(() => jsonldEditor.agents.setSetting("allowEdits", false));
    const refused = await call(page, "quick_add", { classes: ["Forbidden"] });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /not allowed agents to edit/);
    assert.equal((await docGraph(page)).some(n => n["@id"] === "lab:Forbidden"), false);
    await page.evaluate(() => jsonldEditor.agents.setSetting("allowEdits", true));

    // A blank document replaces eight nodes: that is not "8 removed".
    const blank = await call(page, "start_blank_document", { name: "fresh" });
    assert.equal(blank.ok, true);
    assert.equal(await page.evaluate(() => jsonldEditor.graph.order), 0);
    assert.equal(await chip(), "Agent · 1 added, 1 changed, 1 removed", "the chip counts the same as before the new document");

    // ✕ clears the marks; the edits stay.
    await call(page, "quick_add", { classes: ["Thing"] });
    assert.match(await chip(), /^Agent · 2 added/);
    await page.click("#agent-chip .agent-chip-clear");
    assert.deepEqual(await marks(), {});
    assert.equal(await chip(), null);
    assert.equal((await docGraph(page)).length, 1);

    await t.test("a tag added with a link is not counted as a node the agent added", async () => {
        const r = await call(page, "quick_add", { classes: ["Bench"], instances: [{ label: "b1", type: "Bench" }, { label: "b2", type: "Bench" }], links: [{ from: "b1", property: "next to", to: "b2", tag: "left" }] });
        assert.equal(r.ok, true);
        const drawn = await page.evaluate(() => Object.keys(jsonldEditor.app.getCanvas().agentMarks()).filter(id => !jsonldEditor.graph.hasNode(id)));
        assert.deepEqual([await chip(), drawn], ["Agent · 4 added", []]);
    });
    noErrors(page);
});

// ── More ──

test("the welcome page opens a visit, lists the examples and your graphs, and leaves with one click", { skip: SKIP }, async t => {
    const page = await editor(t, { welcome: true });
    await page.waitForSelector("#welcome-overlay #welcome-go-btn");
    assert.ok((await page.$$eval("#welcome-overlay .welcome-section", s => s.length)) >= 3);
    assert.ok(await page.$("#welcome-overlay .welcome-connect input"), "a static page offers to connect to a server");
    await page.click("#welcome-go-btn");
    assert.equal(await page.$("#welcome-overlay"), null);
    assert.equal(await page.evaluate(() => jsonldEditor.app.getFileName()), "sample.jsonld");

    // A document that was worked on is in "Your graphs" on the next visit.
    await load(page, LABS, "labs.jsonld");
    await until(page, () => { try { return JSON.parse(localStorage.getItem("jsonld-editor:autosave")).name === "labs.jsonld"; } catch (_) { return false; } });
    await page.reload({ waitUntil: "domcontentloaded" });
    await booted(page, { welcome: true });
    await page.waitForSelector("#welcome-overlay");
    assert.match(await page.$eval("#welcome-overlay", o => o.textContent), /labs\.jsonld/);
    assert.equal(await page.evaluate(() => jsonldEditor.app.getFileName()), "labs.jsonld", "the autosaved document is restored");
    await page.keyboard.press("Escape");
    await until(page, () => !document.getElementById("welcome-overlay"));
    noErrors(page);
});

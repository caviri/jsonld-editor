# Agents

Conventions for AI agents (and people) working on this project.

## Architecture overview

The app is a **zero-build static site**: plain HTML + CSS + vanilla JS served directly (GitHub Pages). No framework, no bundler. Files are classic `<script>` tags in global scope, loaded in the order listed in `index.html`.

The one exception is **live collaboration**, which is optional: `server/` (Node) serves the same static files plus a sign-in API and a Yjs WebSocket. When it does, `js/collab-boot.js` finds `api/collab/config` and imports the ES modules in `collab/`. A static copy (GitHub Pages) does the same with a server on another site once its address is pasted in 👥 Together or given as `?server=` (`config.server`; the server allows it with CORS). With no server, or `?solo`, the editor runs alone exactly as before.

### Data flow

```
editor text (JSON-LD, or Turtle → rete → JSON-LD)
   → JSON.parse → JsonLd.buildModel()          js/jsonld.js
   → buildGraphDataFromModel / buildSchemaGraphData   js/graph.js
   → ui.applyGraphData (Sigma) / diagram.render (SVG)
   → lintModel() → Problems tab + editor gutter js/lint.js
   → vocab.setDocumentModel() → Term Finder     js/vocab.js
```

`js/app.js` owns this state. Every structural edit (workbench, quick fixes, SHACL "Add to document") goes through `mutate(fn)`, which re-serialises the JSON and replaces the editor text with an undoable operation, then re-applies it.

### File layout

| Path | Purpose |
|---|---|
| `index.html` | DOM structure, CDN tags, script order |
| `css/styles.css` | Base layout and light/dark themes (CSS variables) |
| `css/workbench.css` | Menus, workbench, tools, diagram, editor syntax colours |
| `css/responsive.css` | Scrollbars, touch rules, phone layout (≤ 760 px: drawers, bottom sheet, selection bar, where the minimap, the panel locks and the agent's chip go), and the layout menu's place and height at every size |
| `css/settings.css` | The Settings dialog: the groups of switches, the filter box, the title and Done staying in place while the list scrolls |
| `js/config.js` | Optional type/edge styling, ontology styles, prefixes, vocabulary catalog, search services, `RETE_CONFIG` (version pin) |
| `js/jsonld.js` | `JsonLd`: context processing, IRI expansion/compaction, `buildModel`, raw-document helpers |
| `js/graph.js` | Pure functions: network view, schema view (classes, shapes), legacy validation lookup |
| `js/layouts.js` | `createLayouts(graph, sigma)` |
| `js/panels.js` | `makePanelResizable()` for the editor and workbench |
| `js/editor.js` | `createEditor()`: CodeMirror (JSON-LD mode + overlay, Turtle mode), source index, autocomplete, problem markers |
| `js/ui.js` | `createUI()`: sidebar, details, tables, tool tabs, selection events. `escapeHtml`/`safeHref` — use them for any data rendered as HTML |
| `js/vocab.js` | `createVocabulary()`: term index, search, OLS/Wikidata, live vocabularies |
| `js/rete.js` | `Rete`: lazy engine loader, build/open, import/export, SPARQL, SHACL, term extraction, Turtle/JSON-LD serialisers |
| `js/lint.js` | `lintModel(model, vocab)` → problems with quick-fix actions |
| `js/ontology.js` | `createWorkbench(app)`: Find / Create / Library / @context |
| `js/tools.js` | `createTools(app)`: Problems, SPARQL, SHACL tabs |
| `js/io.js` | `createIO(app)`: templates, open, export, `.rete` dialog |
| `js/diagram.js` | `createDiagram(app, graph)`: box diagram — cards with value rows and output / input link lists (each opened or closed per card), connectors from output rows to input rows, layered / by-type / by-community layouts, collapsible cards and groups |
| `js/canvas.js` | `createCanvasTools(deps)`: the mouse tools on the network graph (select, move nodes, draw, erase), the drawing layer (strokes in graph coordinates), the right-click menu (add a node where the mouse is, node actions, tools), the selection pulse, and — through the `shared` adapter of a shared session — the same node places for everyone, everyone's mouse and "cast my view" |
| `js/canvas-*.js` | The parts of the canvas tools. `js/canvas.js` builds one `core` object (dependencies, layers, settings, helpers such as `toView` / `toGraph` / `nodeRadius` / `strokes()` / `addItem` / `redraw`, and the changing `core.shared`, `core.tool`, `core.penColor`) and gives it to each part's factory; what a part returns is kept as `core.<part>`: `links` (the layer under the nodes: class areas and bands, square / curved links, label detail, link tags), `minimap`, `pen` (pen, eraser, lasso, text, shapes drawn by a script), `views` (saved views, the canvas kept in this browser, the workspace file, and the checks on all that is read back), `media` (pictures, video), `regions` (regions, arrange in a shape), `agent` (cursor, marks, chip), `sharing` (node places, mice, cast). A part may destructure what never changes; it reads `core.shared` / `core.tool` / `core.penColor` and calls other parts (`core.sharing.publish()`) at the moment of use. The object `createCanvasTools` returns is still the only thing the rest of the page calls. Load order: after `js/canvas.js`, before `js/app.js` |
| `js/tour.js`, `css/tour.css` | `createTour(app)` → `{ start, stop, isRunning, current }` (`app.tour`): the guided tour for newcomers. Each step frames one real element and may ask for panels to be open (`needs`); they are put back when the tour ends, and a step whose element is not on screen (or whose `when()` is false) is skipped (phones get a shorter set). A step's `enter` / `leave` show the real thing for its time: the welcome page, the layout menu, the right-click menu, the 🤖 Agents tab. The panel lock is lifted while the tour runs (its panels are opened by script) and put back after. Started from the welcome page or ℹ → *Take the tour*; offered once on a first visit (`localStorage` `jsonld-editor:tour`), never to a scripted browser (`navigator.webdriver`). When a control it points at is renamed or moved, update its step |
| `js/named-graphs.js`, `css/named-graphs.css` | `createNamedGraphs(app, { ui, graph })`: the *Named graphs* sidebar section (absent without named graphs), hiding a graph's nodes (`ui.setVisibilityFilter`), the node's graph in its details (`ui.addDetailsExtension`). Behind `app.namedGraphs()`, `app.setNamedGraphVisible(id, on)`, `app.namedGraphNodes(id)`, `app.nodeGraphs(nodeId)` |
| `js/graph-focus.js`, `css/graph-focus.css` | `createGraphFocus(app, { ui, graph, sigma, notify })` → `app.graphFocus` `{ neighbourhood(ids, depth), path(a, b), clear(), update(), current() }`: show only what is 1–3 links around some nodes, or only the shortest path(s) between two (links count in both directions), with the bar on the graph (`#graph-focus-bar`). It is a **view filter** of `js/ui.js` (`ui.addViewFilter({ node, edge })`), worked out inside what the checkboxes leave (`ui.isFilteredOut`) and again when they or the document change; its controls come through `ui.addActionExtension` (details panel) and `ui.addNodeActions` (the right-click menu reads `ui.nodeActions()`). Cleared by *Reset view* and by `loadText` |
| `js/export-image.js` | `createImageExport(app, { graph, sigma, notify })` → `app.imageExport` `{ svg(), png(), download(format) }`: the picture of the view on screen. PNG: `sigma.refresh()` draws a frame at once and the canvases of `#sigma-container`, the pictures and `#ink-layer` are copied in the same task (a WebGL canvas is empty once the frame has been shown: nothing may be awaited in between). SVG: built from the graph (text escaped with its `xml()`); the box diagram is a copy of `#diagram-svg` with its computed styles written in. Its two menu buttons carry `data-export-image` (not `data-action`) |
| `js/welcome.js` | `createWelcome(app, deps)`: the welcome page (examples, the local library "Your graphs" in `localStorage`, connect together / rooms, the tools list), the Settings dialog (`openSettings()`, `#settings-overlay`: `settingsSection()` puts each switch — a `.welcome-setting` row — under a `heading()`, gives it a `read` function so every row shows the truth after any change, and filters them with the box at the top; styles in `css/settings.css`) and the statistics banner (`stats()`, `updateBanner()` after every render and lint) |
| `js/webmcp.js` | `createAgentTools(app)`: the WebMCP tools (`document.modelContext.registerTool`), the 🤖 Agents tab, permissions and activity log, sketch planning (`get_sketch_widget` / `apply_sketch`) |
| `js/app.js` | Entry point and the `app` API given to the modules |
| `js/collab-boot.js` | `window.CollabBoot`: detects the collaboration server (the page's own, or a remembered / `?server=` address, confirmed when new), the 👥 Together dialog, and imports `collab/client.js` (classic script, loaded before `app.js`) |
| `collab/vendor/collab-deps.mjs` | Yjs + y-websocket in one module, **generated** by `cd server && npm run build:vendor` — do not edit; a server test fails when it is out of date. The server serves its own identical build at this path |
| `collab/model.js` | The shared document model, used by the browser **and** the server: JSON-LD ↔ Yjs (one `Y.Map` per node, each property a `Y.Array` of values), three-way merge (`commitLocal`), the change log and per-node provenance. No imports: it is given `Y` |
| `collab/client.js` | `startCollab(host, config)`: session, WebSocket provider, editor ↔ shared state, undo of one's own changes (`Y.UndoManager`), presence marks, versions and revert |
| `collab/ui.js` | Sign-in, documents and "new or replace?" modals, the presence bar, the 👥 Team tab, who-made-this in node details. Text from others only via `textContent` |
| `css/collab.css` | Styles of the shared-session UI |
| `server/` | The collaboration server: `index.js` (`startServer`), `src/http.js` (static files, API, WebSocket), `src/rooms.js` (one Yjs room per document, persistence, server-side audit log), `src/hf.js` (Hugging Face dataset commits and restore), `src/auth.js`, `src/storage.js`, `src/vendor.js` (bundles Yjs for the browser with esbuild at start-up), `scripts/deploy-space.mjs`. See `server/README.md` |
| `Dockerfile`, `docker-compose.yml`, `deploy/huggingface/` | The container (also a Hugging Face Docker Space) and the Space card |
| `.github/workflows/` | `ci.yml` (syntax, tests, browser tests, Docker), `release.yml` (tags `v*`: GHCR image, GitHub release, Space), `deploy-space.yml` |
| `widgets/sketch.html` | Whiteboard that agents render in their chat. Must stay **self-contained** (no CDN, no storage, works in a `sandbox="allow-scripts"` iframe); `get_sketch_widget` fills the `/*SKETCH-INITIAL*/…/*SKETCH-END*/` block and strips comments and indentation. Its JSON result (`format: "jsonld-editor-sketch"`) is what `apply_sketch` reads — change both together |
| `data/vocabularies/index.json` | Bundled term index — generated by `tools/build_vocab_index.py`, do not edit by hand |

## Conventions

- **No build step.** Every change must work by refreshing the browser.
- **CDN dependencies only, pinned to exact versions.** CodeMirror from cdnjs; Graphology, Sigma, `rete-graph` and the opt-in `@mcp-b/global` bridge from jsDelivr. Do not add `node_modules` to the repo.
- **The rete engine is optional at runtime.** Load it only through `Rete.ensure()` (via the `Rete.*` functions), never at page load. Features that need it must say so while it loads.
- **Never insert document data with `innerHTML` unescaped.** Use `textContent`, or `escapeHtml()` / `safeHref()` from `js/ui.js`. JSON-LD files come from anywhere.
- **Document edits go through `app.mutate()`** so they stay undoable and re-render everything.
- **Config is optional.** Any JSON-LD must render without entries in `js/config.js`.
- **Factory functions** (`createEditor`, `createUI`, …) capture dependencies via closure; avoid new globals other than the module factories.
- **New editor features should get a WebMCP tool** in `js/webmcp.js` when an agent could use them: a JSON-schema `inputSchema`, honest `annotations` (`readOnlyHint`, `untrustedContentHint` for document/remote text, `consequentialHint` for irreversible or outward actions), `write: true` for edits, and a result object (`{ ok, … }` or `{ ok: false, error }`) instead of throwing.
- **Collaboration hooks.** In a shared session, `applyText()` reports every applied edit to the collaboration controller with *how* it was made (`via`: source, workbench, agent, open…) and *why* (`reason` — the `message`/`reason` given to `mutate()`), which becomes the log entry others see: give new edit paths a short, human `reason`. WebMCP tool calls are attributed through `app.withActor()`. Do not call `autosave()` or replace the document directly in a shared session: `loadText()` asks the person first.
- **The shared canvas.** In a shared session the node places, the drawings and the saved views live in the Yjs types `canvas-pos`, `canvas-ink` and `canvas-views` (not the document: no log, no undo, not in its exports — the workspace file carries them), and mice, casts and the agent's marks in awareness. A layout is sent to the others only when the person caused it (`render({ remote })`): a layout caused by someone else's edit follows their places instead. Awareness changes many times a second: do work on `presence` only (it skips mouse moves).
- **SPARQL and SHACL have two homes**: a tab of Data & tools and a section of the source editor (`app.setEditorSection("sparql" | "shacl" | null)`). There is one editor and one result of each (`tools.mount`): it moves to where it was opened last. A SPARQL run says which `.rete` graph it queried (built now, or kept since the document last changed).
- **A CONSTRUCT result can be drawn without changing the document** (`app.previewConstruct` / `app.exitPreview`): while `state.preview` is set the graph view shows the result, nothing of it is shared, and any change of the document ends it. SHACL results ring the checked nodes and name the properties at fault (`highlightShacl` → `canvas.setHighlights`).
- **Follow the agent** (`js/webmcp.js`, setting `follow`, on by default): a tool call shows what it does (`followBefore` / `followAfter`) and calls wait for one another. Give a new tool a line there when it has something to show.
- **The Data & tools panel can live in another window** (⧉, `ui.popOutDataPanel()`): the panel's own DOM is moved there. Code that works on the panel must look inside it (`dataPanel.querySelector…`, an element's `ownerDocument`), never `document.querySelector` / `getElementById` for something in the panel.
- **What a person made is kept, and checked when it comes back** (`js/canvas-views.js`). Saved views: the room's Yjs map `canvas-views` in a room (key: the name in small letters), else `localStorage` `jsonld-editor:saved-views`. Alone, the items and the node places of each document name are kept under `jsonld-editor:workspace:<name>` (`{ v, items, pos: { view: { id: [x, y] } }, savedAt }`; an item over 200 KB is not kept and the person is told once; the 20 documents used last) and put back when that name is opened again (`core.sharing`: after the page's own layout). The workspace file (`canvas.exportWorkspace()` / `importWorkspace(text)`, format `jsonld-editor-workspace`, `version` 1) holds views, items, positions and the display settings; import merges. **Everything read from a file, from `localStorage` or from the room goes through `cleanItem` / `cleanView` / `cleanPlaces` first** (known fields only, types, lengths, counts; pictures through `core.media.okSrc`): give a new kind of item or a new field its lines there, or it is dropped on the way back. A change of the file's shape that old editors cannot read needs a new `version`.
- **Canvas annotations** are one list (`canvas.items()`): strokes `{ pts }` and texts `{ t: "text", x, y, text }`, in graph coordinates, never part of the document. Canvas switches live in `canvas.settings()` / `setSetting()` and are shown in the Settings dialog (`settingsSection()` in `js/welcome.js`): add new ones there with `canvasRow(title, hint, key)` under the heading they belong to.
- **The password can come with the address** (👥 Together): `CollabBoot.connect(address, password)` checks it, keeps it in `sessionStorage` for the reload, and `takePassword` hands it to the sign-in once; then only the name is asked.
- **Presence fields** (Yjs awareness): `at` is the time stamp that `setPresence` adds to every update, so never use it for data. `agent` is what a person's AI agent does, for the others to draw (`js/canvas-agent.js`: `{ n, cur, add, chg, tot }` — the node it is at, its 40 latest marks, the counts; `n` changes with every update, which is how `collab/client.js` knows to tell the canvas). The whole presence is sent again with every mouse move: keep fields small, and send on events (throttled), never per frame. The text cursor is `caret: { dl, ch }` (line inside the node's block, column) with `fmt`; a cursor is drawn only for people in the same format.
- **Square links** hide Sigma's links with an `edgeReducer` and draw them on `#square-links-layer` (under the nodes) from the links' own attributes: anything that recolours or hides a link keeps working, link hover does not.
- **Layouts** live in `js/layouts.js` (`areas`, `layered`, …); the app remembers one per view (`layoutByView`). The class areas and bands are drawn by `js/canvas.js` from where the nodes are, on the layer under the nodes.
- **A graph at hand** (`js/io.js`: `setSource`, `sourceDialog`): CONSTRUCT results are merged with the document's own triples and applied with `app.replaceText` (one edit).
- **A finding points at the graph** with `app.showOnGraph(ids)` (select, zoom over all, pulse): use it for any list of results that names nodes.
- **Collaboration code** in `collab/` and `server/` is ES modules; the server's npm dependencies are pinned exactly in `server/package.json` (lockfile committed). The browser gets Yjs from `collab/vendor/collab-deps.mjs` (built from the server's lockfile), never from a CDN, so both sides use the same version. **Never load code from a collaboration server's address**: on a static page that address comes from a link. Requests to the server go through `api()` in `collab/client.js` (it uses `config.server`); storage keys for a session carry the server's host. A guest (`user.scope`) is limited in `server/src/http.js`: give every new API route a deliberate place in that guard.
- **Named graphs.** `JsonLd.buildModel` gives every node `graphs` (the graphs it is described in: a name, or `null` for the default graph; `graphName` is the first name) and the model `graphs` (the names, in order). An unnamed `@graph` is the default graph only as the document's own top-level object; elsewhere it is a blank-node graph (`_:graphN`), as the engine reads it. In the engine a plain pattern (`?s ?p ?o`) reads the **default graph only**: code that means "the whole document" uses `Rete.allQuads` / `Rete.documentQuads` (`[s, p, o, g]`) with `Rete.quadsToJsonld`, which keeps the graphs, or `allTriples` (all graphs merged, for Turtle / N-Triples / SHACL). A CONSTRUCT result has no graphs: it goes to the default graph. Hiding a graph is a view filter, never an edit.
- `window.jsonldEditor` exposes `{ app, state, vocab, Rete, JsonLd, sigma, graph, agents, tour }` for debugging in the console.

## Testing

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

Check:
1. The sample renders; the Problems tab lists the 5 invalid membership IRIs; *Verify with rete* reports them missing.
2. Layouts (Force / Circular / Radial / Hive by class / Grid), the schema view 🧬, the box diagram ▭ and external IRIs 🌐.
3. Editor: syntax colours, Ctrl+Space suggestions, live apply, Turtle view round trip, resizing (drag the edge, ⇔), undo after a workbench edit.
4. Workbench: search "creator"; select a Person → *Add property*; Create a class (the reuse hint appears) and an instance.
5. New → Ontology starter; SHACL tab → Generate from ontology → Add to document → Validate.
6. Export Turtle / N-Triples / `.rete` with a card; re-open the `.rete` file.
7. Dark theme.
8. Box diagram: ⬇ Mermaid downloads a `.mmd` that mermaid.live renders (schema view → classDiagram, instances → flowchart); link rows inside cards, ⇄ Links → Inputs (connectors end on input rows; each card's OUTPUTS / INPUTS bar opens and closes on its own), Layout → Grouped by type / community, ▸/▾ on cards and groups, Ctrl/⌘+click multi-select and group drag.
9. WebMCP: launch Chrome with `--enable-features=WebMCP` (or the flag), open the 🤖 Agents tab (50 tools registered), call `await document.modelContext.getTools()` and `executeTool(...)` from the console.
10. Sketch: open `widgets/sketch.html`, draw two boxes and an arrow (✏️ Draw: a loop → box, a line box → box → arrow), ✅ Done; paste the result into 🤖 Agents → Sketch in a chat → Preview, then Apply (one Ctrl+Z undoes it). Copy prompt for a chat puts the instructions plus the widget on the clipboard.
11. Live collaboration: `cd server && npm ci && npm test && npm run test:e2e` (the end-to-end test drives two people in headless Chrome; set `CHROME_PATH` if Chrome is not found). By hand: `EDITOR_PASSWORD=pw npm start`, open http://localhost:7860 in two browser profiles, sign in as two names, and check presence rings, the 👥 Team log, Ctrl+Z (only your own changes), versions, and that `?solo` opens the editor alone.
12. Guided tour: ℹ → *Take the tour*. Walk it with Next / → and back with ←: every step frames its element (the welcome page, the layout menu, the right-click menu and the 🤖 Agents tab open for their steps), the card stays in the window and off the element, the editor, workbench and Data & tools open for their steps; Esc ends it and the panels are as before. Repeat in the dark theme and in a window narrower than 760 px (shorter set of steps).

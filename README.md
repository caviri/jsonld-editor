# JSON-LD Explorer

Browser-based editor for [JSON-LD](https://json-ld.org/) graphs and ontologies: design an ontology by **reusing existing vocabularies**, edit instances, validate them, and publish the result as a queryable [rete](https://github.com/caviri/rete) file. Built with **Sigma.js**, **Graphology**, **CodeMirror** and the **rete** WebAssembly engine. No server, no build step: it runs as a static site (GitHub Pages works).

Want to **edit together**? Run the optional collaboration server (Docker, or a Hugging Face Space in one command): people join with a shared password, edit the same graph live, see each other, and every change is logged with who made it. See [Live collaboration](#-live-collaboration).

![JSON-LD Explorer demo](json-ld-explorer.gif)

---

## ✨ Features

| Area | What you get |
|---|---|
| **Any JSON-LD** | `@context` prefixes and aliases, `@vocab`, `@base`, `@type` arrays, nested nodes, `@graph`, `@list`, `@reverse`, value objects. Types and colours come from the document; `js/config.js` styling is optional. |
| **Open / save** | New from templates (ontology starter, SKOS scheme, empty dataset, sample). Open JSON-LD, Turtle, N-Triples, N-Quads, TriG or `.rete` from a file, a URL, drag and drop, or `?src=URL`. Work is autosaved in the browser. |
| **Term Finder** (Ctrl+K) | Search 15 bundled vocabularies (schema.org, DCTerms, DC, FOAF, SKOS, PROV-O, ORG, DCAT 3, OWL-Time, SHACL, VANN, OWL, RDFS, RDF, XSD), any vocabulary you load, the terms of your document, plus **OLS** (EMBL-EBI, 270+ ontologies) and **Wikidata**. Insert a term, add it to the selected node, use it as a type, subclass it, or declare it. |
| **Create by reuse** | Forms for classes, object/datatype properties, instances and an ontology header. While you type a name, existing terms with that name are suggested ("Research dataset" → `schema:Dataset`, `dcat:Dataset`). New instances are pre-filled with the properties declared for their class. |
| **Vocabulary library** | Load SOSA, SSN, vCard, LOCN, ADMS, DQV, ODRL, LDP, ActivityStreams, BIBO, QUDT units… or your own ontology (URL or file, including `.rete`). A reuse report shows how much of the document comes from established vocabularies. |
| **Source editor** | JSON-LD **or Turtle** view of the same document, syntax colouring (keywords, IRIs, prefixed names, bracket depth), vocabulary autocomplete (Ctrl+Space; missing prefixes are added), live apply, code folding, problem markers, minimap. Resize by dragging its edge; ⇔ toggles half screen. Every edit from the UI is undoable with Ctrl+Z. |
| **Views** | Network view (force, circular, radial, grid layouts); **schema view** 🧬 (classes, subclassing, domain → range, links observed in the data, SHACL shapes on their target classes); **box diagram** ▭ (each node as a card: its values, then its **outputs** (links from it) and, optionally, its **inputs** (links to it) — one row per link, with the right-angled connector leaving from the output row and arriving at the matching input row; a UML-like class diagram in the schema view). **⇄ Links** in the diagram toolbar shows or hides each list and opens or closes it on the selected cards or all cards; each card's OUTPUTS / INPUTS bar opens or closes just that list. The diagram lays cards out in layers or **groups them by type or by community**; cards and groups collapse/expand. External IRIs 🌐 and `rdf:type` links Ⓣ are optional. **Ctrl/⌘+click** selects several nodes (network and diagram); dragging a selected card moves them all. |
| **Problems** | IRIs that RDF tools silently drop, keys that do not map to an IRI, undefined prefixes, misspelled vocabulary terms ("did you mean `schema:name`?"), strings that should be links, undeclared terms, missing labels/definitions/domains/ranges, with one-click fixes. **Verify with rete** compares the document with its real RDF conversion. |
| **SPARQL** | SPARQL 1.1 over the document in the browser (optional OWL 2 QL reasoning). CONSTRUCT results can be opened as a new document, e.g. to extract the ontology module. |
| **SHACL** | Generate starter shapes from the ontology (domain/range), the data, or both; load shapes from `.ttl`; keep shapes in the document next to the ontology and instances; validate; see ✓/✗ badges on the graph. |
| **Export** | JSON-LD, the ontology module alone (for others to reuse), Turtle, N-Triples, N-Quads, **`.rete` with a Dataset Card** (title, licence, creators, keywords), and the **diagram as Mermaid** (`.mmd`, or Markdown with a `mermaid` block that GitHub renders): a `classDiagram` for the schema view, a `flowchart` with one subgraph per group for the instance view — also from the diagram toolbar (⬇ Mermaid). |
| **Phones & touch** | Below 760 px wide the sidebar, source editor and workbench become full-screen drawers (one at a time; tap the dimmed backdrop to close), the bottom panel becomes a sheet with stacked panes, and a tapped node shows in a small bar with **Details**. The box diagram pans by dragging, **pinch-zooms** and opens the source on a double tap; panel edges resize by touch. The layout menu ⊞ hangs from the top of the button column and scrolls when it is taller than the graph (any screen size); on a phone the minimap gives way to the bar of the selected node. Thin themed scrollbars throughout. |
| **Canvas and views** | Right-click the graph to add a class, instance or property where the mouse is and to change the mouse tool (select, move nodes, draw, erase); a **hive plot** layout with one axis per class; a ring pulses around a node when it is selected. **SPARQL** and **SHACL** are also sections of the source editor: a query says which `.rete` graph it ran on, a CONSTRUCT result can be **shown in the graph** (with *Back to the document*), and a SHACL run rings the checked nodes and names the properties at fault. **Data & tools → Classes** lists the classes with their colours. With **Follow the agent**, WebMCP calls show what they do as they run. |
| **Guided tour** | New to this? **ℹ → Take the tour** (also on the welcome page) walks through the screen one thing at a time (15 steps, 10 on a phone): the welcome page, files, the graph, the views, the layout menu with its link styles and saved views, the right-click menu, the source editor and its SPARQL / SHACL sections, the workbench, Data & tools, agents, editing together, the panel lock, Settings and help. Next / Back / Skip, or → ← and Esc; panels it opened are closed again at the end (a panel lock that was on is lifted for the tour and put back). |
| **Settings** | **⚙** (graph buttons, right-click menu, welcome page) lists every switch under five headings — Graph, Canvas and collaboration, Editor, Agents, General — with a box at the top that finds a setting by a word of its name or its explanation. |
| **Notes on the canvas** | Besides drawing, **write text** on the canvas (right-click → *Write text here…*, or the 🔤 tool): it stays with the graph, is shared in a room, and is not part of the document. A thin **grid** behind the graph moves and zooms with it. Agents can read the layout and the annotations (`get_canvas_layout`: node coordinates from the bottom-left corner, texts, drawings and the nodes they are near). The welcome page has a **Settings** section (grid, selection pulse, click sound and vibration on drag and drop, theme, agent switches). |
| **More on the canvas and the editor** | **Select by drawing**: the ➰ tool selects the nodes inside the line you draw, and right-clicking a drawing selects the nodes inside it. In a room each person draws in their own colour and a small **name tag** says who drew what. **Square links** (layout menu ⊞ or Settings) draw the network's links with right angles. The **middle mouse button** drags the canvas whatever the tool. **⚙ Settings** (graph buttons, right-click menu, welcome page) holds the switches, including tooltips, table sync and type links. The source editor **wraps long lines** under their own text, opens wider with larger type, and in a room shows **each person's cursor** in the text, in JSON-LD and in Turtle. |
| **Reading a graph** | **Areas by class** (the default layout) gives every class its own area, puts linked classes next to each other and draws one band per pair of classes with the number of links; **Layers** puts what a node points to above it (the default in the ontology view). **Square links** lays the graph out in layers and draws right-angled links. *Class areas* can be switched off in the layout menu. |
| **Part of a graph** | Opening a `.rete` file asks what to bring: everything, one class, the ontology, or your own **CONSTRUCT** query. The graph stays at hand: *Open ▾ → Add from a graph (CONSTRUCT)…* adds more to the document at any moment, from the same or another `.rete`/RDF file, as one undoable edit. |
| **Quick agents** | `quick_add` adds any number of classes, instances and links in one call. The *Quick agent* setting runs agent calls at full speed and shows only the graph. |
| **Tags on links** | Right-click a link → *Tag this link…* puts a short label on the link itself, drawn along it so it tilts with the link. In the document a tag is standard RDF reification (an `rdf:Statement` naming the triple, with the tag as `rdfs:label`), so it survives export and SPARQL can read it; these statements are not drawn as nodes. |
| **The agent as a person** | While an agent works, it shows on the graph like someone in a room: a violet cursor named *🤖 Agent* where it is, a pulse and a ring on every node it added (solid) or changed (dashed), and a chip that counts its contributions (click it to see them all, ✕ to clear the marks). In a room everyone sees it, as *🤖 Agent (via <name>)*, with the rings and the chip. |
| **Less clutter** | Zoomed out, labels thin out step by step: the type badge on every node goes first (each class area carries the name once), then the link labels, then the labels of the small nodes. Links can be **straight, curved or square** (layout menu ⊞ or Settings). The SPARQL section has a **Format** button that lays a query out over several lines; queries an agent writes arrive formatted. |
| **Regions** | An agent can shade a named region of the canvas around a set of nodes and gather them into it (`draw_region`); right-click a region to select its nodes or remove it. Regions follow their nodes, are shared in a room, and are not part of the document. |
| **Minimap** | The whole graph in the bottom-left corner with a frame for what is on screen; click or drag in it to move the view. |
| **Nodes into a shape** | Select nodes, draw a closed shape with the pen, right-click the drawing → *Move the selected nodes inside*: they are spread evenly inside it. Agents do the same with `arrange_in_polygon`. |
| **Pictures, video and agent drawings** | Right-click the canvas → *Picture or video here…* puts an image, a GIF or a video on the canvas from a link or a file (4 MB; about 650 KB in a shared room). Agents do the same with `add_canvas_media`, and draw with the pen with `draw_on_canvas` (circle nodes, arrows, underline, free lines). |
| **JSON-LD 1.2 annotations (draft)** | JSON-LD 1.1 is the default. A setting writes link tags as `@annotation` on the link itself (the JSON-LD-star syntax proposed for 1.2) instead of an `rdf:Statement` node. Documents using `@annotation` are understood either way; for SPARQL, SHACL and export they are converted to `rdf:Statement`. |
| **Saved views** | The layout menu ⊞ keeps named arrangements for each document: every node's place, the graph view, the link style and the zoom. Click a name to return to it. In a room the views belong to the room: everyone has the same list, live. Agents use `saved_views`. The box diagram has the same reference grid and minimap as the network view. |
| **Nothing made is lost** | Outside a room, the drawings, notes, regions and pictures and the places of the nodes are kept in this browser for each document name and are back after a reload (a picture over 200 KB is not kept: a notice says so). **Export ▾ → Workspace (.json)** writes the saved views, the canvas, the node places and the display settings of the open document to one file; **Open ▾ → Workspace file…** (or *File…*, or dropping it on the page) merges it in, here or in another browser — a view with the same name is replaced, nothing is added twice — and in a room writes it into the room. *Clear drawings and text* in the right-click menu removes exactly those: regions and pictures have their own *Remove*. |
| **Moving notes and pictures** | Drag a text or a picture on the canvas to put it somewhere else (select or ✋ move tool); in a room it moves for everyone. |
| **Undo on the canvas** | What you (or your AI agent) did on the canvas can be taken back and done again: a drawing, text, region or picture added, removed or moved, a node dragged, and a layout, a gathered region, nodes arranged in a shape or a saved view applied, as one step each (the last 100). **Ctrl/⌘+Z** and **Ctrl/⌘+Shift+Z** (or Ctrl+Y) when you last worked on the graph, the **↶ ↷** buttons after ✏️, or the right-click menu; the tooltip names the step. It is separate from the undo of the document (Ctrl+Z in the source editor; in a room, Ctrl+Z on the graph still undoes your own document changes once the canvas has no step of yours left). In a room only your own steps are undone, and only where the canvas is still as you left it: a stroke someone already erased or a node someone moved after you stays as it is. |
| **Retrieval lab (GraphRAG-style)** | 🧪 in the graph's buttons: give an OpenAI-compatible endpoint and a token, load its models, choose an embedding model (and a rerank model), and embed the nodes. Each node is embedded as a text (label, types, values, links in and out; the template is shown and adjustable). Ask a question and retrieve with three strategies: nearest nodes, nearest plus neighbours, nearest plus the paths between them, and nearest plus paths *by meaning*; compare them side by side (nodes, links, context size, time), see the retrieved part on the graph and the context a model would get. Vectors are cached in the browser. The token stays in the browser; node texts and questions go to the endpoint. **Path by meaning**: between two nodes, the path whose steps join nodes that are alike (or that stay close to a question), shown next to the path with the fewest links. Agents use `rag_status`, `rag_search`, `rag_path`, `rag_index`, `rag_node_text` and never see the token. |
| **Panel lock** | The 🔓 under the side expanders locks the panels: a closed panel stays closed until you open it yourself, so the graph stays in full view while an agent edits. |
| **Welcome page and banner** | A visit starts on the welcome page (🏠 brings it back): the bundled examples, **your graphs** (the last version of each document, kept in this browser), a field to connect together (in a shared session: the rooms and who is in each) and every tool one click away. The banner at the top runs the open document's numbers as one continuous line: triples, named graphs, nodes, objects by type, problems. **Data & tools** opens in its own window with ⧉, and findings (Problems, SPARQL and SHACL results) zoom over their nodes with *Show on the graph*. |
| **Named graphs** | A document with RDF named graphs (`{"@id": …, "@graph": […]}`) gets a **Named graphs** section in the sidebar: the default graph and every named graph with its node count, a checkbox that shows or hides its nodes, and ◎ to select them. A node's details name its graph. Opening TriG, N-Quads or a `.rete` file **keeps the named graphs** (also *Open ▾ → a `.rete` → Everything*); N-Quads and `.rete` export keep them too, and SPARQL reaches them with `GRAPH ?g { … }` (a plain pattern reads the default graph). Turtle and N-Triples have no graphs: exporting to them, the Turtle source view and SHACL take all graphs together, and editing in the Turtle view puts everything in the default graph. |
| **Live collaboration** | With the [collaboration server](server/README.md): shared password sign-in, several people editing the same documents at once (Yjs), presence on the graph, diagram and source, a log of **who changed which node, when, and how**, per-node history, named and automatic versions, Ctrl+Z for your own changes only, and commits to a Hugging Face dataset. |
| **Find your way in a big graph** | Select a node (or several) and **Show only the neighbourhood** — 1, 2 or 3 links away — from its panel or the right-click menu; select two nodes and **Show the path between them** (the shortest one, whatever the direction of the links; every shortest path when there are several, up to 12; a notice when nothing joins them). A bar on the graph says what is shown ("Neighbourhood of X · 2 links · 14 nodes"), changes the depth and brings the whole graph back. It works inside what the Types and Named graphs checkboxes leave, follows them when they change, and is cleared by ↺ *Reset view* and when another document is opened. It also applies to the box diagram. |
| **Picture of the graph** | **Export ▾ → Image (.png)** or **Image (.svg)**: the view as you see it now (zoom, place, filters, focus), without the buttons and the minimap. The PNG is the screen's own layers at the screen's pixel ratio (class areas, links, nodes, labels, drawings, notes, pictures); a picture from a site that does not allow copying is left out and the notice says so. The SVG is a real vector drawing made from the graph: nodes, labels, straight links with arrowheads, class areas, regions, drawings and notes. With the box diagram on screen, it is the diagram that is exported. |
| **Agents (WebMCP)** | The editor registers 55 tools with [WebMCP](https://webmachinelearning.github.io/webmcp/) (`document.modelContext`) so AI agents in the browser can work on your behalf: read the document, search vocabularies, create classes/properties/instances, set values, fix problems, query with SPARQL, validate with SHACL, export — and show you a whiteboard in the chat to sketch the ontology. See [Agents](#-agents-webmcp). |

## 🔗 rete compatibility

The editor uses [`rete-graph`](https://www.npmjs.com/package/rete-graph) (pinned in `js/config.js`, loaded from jsDelivr **only when a rete feature is used**, ~8.5 MB). Nothing is uploaded: the engine runs in the page.

- **Export → .rete file…** builds a `.rete` with an embedded Dataset Card. Host it on any static server with HTTP range requests and query it with `rete query`, Python, JavaScript or the [rete playground](https://caviri.github.io/rete/docs/playground.html).
- **Open** accepts `.rete` files (local or URL) and converts them to JSON-LD (up to 20,000 triples; configurable).
- Turtle / N-Triples / N-Quads import and export, the Turtle source view, SPARQL, SHACL, live vocabulary loading and *Verify with rete* all use the same engine, so what you see is what `rete build` will store.

## 👥 Live collaboration

The page is still a static site. It becomes a shared editor with a collaboration server ([`server/`](server/README.md)), either served by it or, from any static copy such as GitHub Pages, by pasting the server's address in **👥 Together** (you are asked for the password next):

- **One canvas.** Everyone has the nodes in the same places (move one with ✋ and it moves for all), sees the others' mouse over the graph, and can **draw** on it (✏️). Right-click the graph for the menu: add a class, instance or property where the mouse is, change the mouse tool (select, move, draw, erase), pick the pen colour, or **cast your view** — after a confirmation, the others see the graph as you do, and can go back to their own. A ring pulses around a node when someone selects it.
- **Rooms and invitations.** **👥 Team → Rooms** shows every room (a shared document) and who is editing in it now. Open a new room, join another, and invite people: the ones online get a Join button, anyone else a link (with the password) or a **guest link** (no password, that room only, for a limited time). A guest link is made for someone who **can edit** or who **can only look**: a read-only guest sees the document, the canvas and everyone's changes as they happen, shows their own name, selection and mouse, and cannot change anything in the room — not the document, the drawings and notes, where the nodes are or the saved views, and no versions. They see a *You can look, not edit* badge, the people lists say who can only look, and the server enforces it (it drops every change that connection sends and refuses it on the API), whatever page the guest uses.
- **Join** with the shared password (`EDITOR_PASSWORD`, a secret) and a name and colour of your choice. **📄** lists the shared documents and who is in each (open one, create one from a template, a copy or a file, delete one); the **⋯** menu renames the open document, saves a version and copies an invite link to it. New and Open ask whether to open the file as a new shared document or replace the current one for everyone.
- **Edit together.** Workbench edits, the source editor and AI-agent tools all write to the same shared graph, merged **node by node, property by property** ([Yjs](https://yjs.dev)): two people changing the same node keep both changes, and the result is always valid JSON-LD. While you type in the source with *Live* off, the others' changes show in the graph and merge with your text when you apply it.
- **See each other.** Avatars in the sidebar (click one to go where that person is), coloured rings and name tags on the nodes others select, in the network and the box diagram, and their names in the source next to the node they edit. Nodes just changed by someone flash in their colour.
- **Who did what.** The **👥 Team** tab lists every change: who, when, how (source, workbench, AI agent and tool, undo, revert, restore), the nodes added, changed or removed, and each property before and after; filter by person, node or text, select the nodes, or **revert** a change. The details of a node say who created it, who last edited it and who contributed, with its full history. The server keeps the complete log (`history.jsonl`) under each person's signed-in name.
- **Undo your own work.** Ctrl+Z (Ctrl+Y to redo) undoes only your own changes, never someone else's.
- **Versions.** Save a named version; the server also keeps one every 30 minutes of activity. Compare any version with now, restore it (for everyone, logged and undoable) or download it.
- **Version control on Hugging Face.** With `HF_TOKEN` and `HF_DATASET`, the documents, their history and versions are committed to a dataset every few minutes, with one file per node so the Hub shows **the history of each node**, and commit messages that say who changed what. A restarted server (a free Space) gets its documents back from the dataset.

```bash
docker run -p 7860:7860 -e EDITOR_PASSWORD=change-me -v jsonld-data:/data ghcr.io/caviri/jsonld-editor:latest
# or from a clone: docker compose up -d   /   cd server && npm ci && EDITOR_PASSWORD=change-me npm start
```

**On a Hugging Face Space** (a Docker Space, free hardware is enough):

```bash
cd server && npm ci
HF_TOKEN=hf_... node scripts/deploy-space.mjs you/jsonld-editor --password "a good one" \
    --dataset you/jsonld-documents --dataset-token hf_...
```

Share the Space link and the password. Every setting (titles, limits, sync interval…) is in [server/README.md](server/README.md). Opening the page with `?solo` uses the editor alone, without the shared session.

## 🚢 CI and releases

- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) on every push and pull request: every script parses, the server and model tests, two people editing together in headless Chrome, and the Docker image builds and answers.
- **Releases** ([`release.yml`](.github/workflows/release.yml)): push a tag such as `v1.2.0`. The CI runs, a multi-arch image goes to `ghcr.io/caviri/jsonld-editor` (`1.2.0`, `1.2`, `latest`), and a GitHub release gets the static site (`.zip`, for any static host) and the editor with its server (`.tar.gz`).
- **Hugging Face** ([`deploy-space.yml`](.github/workflows/deploy-space.yml)): after each release, or by hand from the Actions tab, the Space is updated when the repository variable `HF_SPACE` and the secret `HF_TOKEN` are set (optionally `HF_DATASET`, `HF_DATASET_TOKEN`, `EDITOR_PASSWORD`).

## 🤖 Agents (WebMCP)

The page exposes its functionality as **WebMCP tools** so an AI agent running in the browser can act for the user, in the user's own page:

| Read (15) | Edit (16) |
|---|---|
| `get_document_overview`, `get_document_source`, `list_nodes`, `describe_node`, `search_terms`, `get_class_properties`, `list_problems`, `run_sparql`, `generate_shacl_shapes`, `validate_shacl`, `export_document`, `export_mermaid`, `list_vocabularies`, `show_in_graph`, `get_sketch_widget` | `create_class`, `create_property`, `create_instance`, `set_property`, `remove_property`, `add_type`, `declare_reused_term`, `add_prefix`, `apply_problem_fix`, `add_shapes_to_document`, `delete_node`, `load_vocabulary`, `create_ontology_header`, `open_document`, `download_file`, `apply_sketch` |

- **Sketch in the chat.** `get_sketch_widget` gives the agent a self-contained whiteboard ([`widgets/sketch.html`](widgets/sketch.html), no network) and step-by-step instructions to render it inside the chat — a ChatGPT canvas, a Claude artifact, any HTML preview. You draw boxes (classes; ✏️ Draw turns a closed loop into a box), attributes inside them (`title: string`) and arrows between them (properties; `is a` = subclass); existing classes can be placed on the board for reuse. ✅ Done → 📋 Copy result gives a `SKETCH RESULT` text to paste back; `apply_sketch` previews it (`dry_run`, with similar existing terms) and then creates the `owl:Class`, `owl:DatatypeProperty` and `owl:ObjectProperty` terms (domain/range, `rdfs:subClassOf`) as one undoable edit. Chats without WebMCP work too: **🤖 Agents → ✏️ Sketch in a chat → Copy prompt for a chat** copies the same instructions and widget; the chat reviews your sketch and suggests terms to reuse, and you paste its JSON back into the same panel → Preview → Apply.
- **Agents propose, you approve.** With *Agents propose, I approve* on (⚙️ Settings → Agents, or the 🤖 Agents tab; off by default) an agent's edit does not change the document at once: a card on the graph says what the agent wants to do (for a tool with a preview, the nodes it would add, change or remove; otherwise what it sent), with **Accept**, **Reject** and **Accept all for this session**. The call waits for the answer, one card at a time; no answer in 2 minutes is a rejection, and the agent is told (`{ ok: false, error: "The user rejected this change." }`). Tools that only read, and the canvas tools, are not held. In a shared room you joined with a read-only guest link, the editing tools fail with a message instead.
- **Activity log.** The 🤖 Agents tab records every tool call (input, result, duration) and, for edits, **which nodes were added, changed or removed** — click an entry for details or to select those nodes in the graph. Lifecycle events (registration, bridge, permission changes, browser WebMCP events) are logged too. Filter by calls / edits / errors / lifecycle, download the log as JSON, and find the same entries in the DevTools console as `[WebMCP] …` (switchable). The log survives reloads in this browser.
- **Safety.** Read tools carry `readOnlyHint`; tools that return document or remote text carry `untrustedContentHint`; replacing the document, deleting and downloading carry `consequentialHint`. Every edit is an ordinary editor edit (undo with Ctrl+Z, autosaved). The **🤖 Agents** tab (bottom panel) shows the status, logs every call, and lets the user switch off edits or all tools.
- **Where it works.** Natively in Chrome with the WebMCP origin trial or `chrome://flags/#enable-webmcp-testing` (on `https://` or `localhost`). For a deployed site, put your origin-trial token in `WEBMCP_CONFIG.originTrialToken` (`js/config.js`). Elsewhere, switch on **Connect the MCP-B extension** in the Agents tab: it loads the pinned [`@mcp-b/global`](https://github.com/WebMCP-org/npm-packages) bridge so the [MCP-B extension](https://chromewebstore.google.com/detail/mcp-b-extension/daohopfhkdelnpemnhlekblhnikhdhfa) can reach the tools.
- From the console, `jsonldEditor.agents.call("search_terms", { query: "creator" })` runs a tool exactly as an agent would.

## 🚀 Quick start

```bash
python3 -m http.server 8000     # any static file server
# open http://localhost:8000
# or http://localhost:8000/?src=https://example.org/data.jsonld
```

Push to GitHub and enable **GitHub Pages** to publish it — no build step. To edit together, run the [collaboration server](#-live-collaboration) instead.

### Keyboard

| Keys | Action |
|---|---|
| Ctrl+K | Open the Term Finder |
| Ctrl+Space | Suggest terms in the editor |
| Ctrl+Enter | Apply the editor (also runs SPARQL / SHACL in their tabs) |
| Ctrl+S | Download the source (JSON-LD or Turtle) |
| Shift+Alt+F | Format the JSON |
| Ctrl+Z | Undo, including edits made from the workbench (in a shared session: only your own changes) |
| Ctrl+Y | Redo |

## 📁 Project structure

```
├── index.html               # Page shell, CDN tags
├── css/
│   ├── styles.css           # Base layout and themes
│   ├── workbench.css        # Workbench, tools, diagram, editor colours, menus
│   ├── responsive.css       # Scrollbars, touch, phone layout
│   ├── settings.css         # The Settings dialog (groups, filter box)
│   ├── permissions.css      # "You can look, not edit" and the agents' proposal card
│   └── collab.css           # Shared-session UI (only used with the server)
├── js/
│   ├── config.js            # Optional styling, prefixes, vocabulary catalog, rete pin
│   ├── jsonld.js            # Small JSON-LD reader: contexts, IRIs, model
│   ├── graph.js             # Model → network / schema view data
│   ├── layouts.js           # Force, circular, radial, grid
│   ├── panels.js            # Resizable side panels
│   ├── editor.js            # CodeMirror: JSON-LD/Turtle, colours, autocomplete
│   ├── ui.js                # Sidebar, details, tables, tool tabs
│   ├── vocab.js             # Vocabulary library and term search
│   ├── rete.js              # rete engine bridge (build, import, export, SPARQL, SHACL)
│   ├── lint.js              # Problems
│   ├── ontology.js          # Ontology workbench (Find, Create, Library, @context)
│   ├── tools.js             # Problems, SPARQL and SHACL tabs
│   ├── io.js                # New / Open / Export, .rete dialog
│   ├── diagram.js           # Box diagram view (cards, link rows, groups)
│   ├── tour.js              # Guided tour for newcomers (styles: css/tour.css)
│   ├── webmcp.js            # WebMCP tools for in-browser AI agents
│   ├── collab-boot.js       # 👥 Together: loads collab/ when the page has a collaboration server
│   └── app.js               # Wiring and document state
├── collab/                  # ES modules, loaded only in a shared session
│   ├── model.js             # The shared graph (Yjs): merge, log, provenance (browser + server)
│   ├── client.js            # Sync with the editor, presence, undo, versions
│   └── ui.js                # Sign-in, documents, presence bar, 👥 Team tab
├── server/                  # Collaboration server (Node, see server/README.md)
├── deploy/huggingface/      # The Space card (README) used by the deploy script
├── Dockerfile, docker-compose.yml
├── .github/workflows/       # CI, release, Hugging Face deploy
├── widgets/
│   └── sketch.html          # Self-contained whiteboard that agents show in the chat
├── data/
│   ├── sample.jsonld.json   # Default example (Open Pulse)
│   ├── validation_results.json  # Optional legacy validation overlay
│   └── vocabularies/index.json  # Bundled term index (generated)
└── tools/build_vocab_index.py   # Regenerates the term index
```

### Updating the bundled vocabularies

```bash
pip install rdflib
python tools/build_vocab_index.py
```

Edit `VOCABULARIES` in that script to add or remove a vocabulary. Vocabularies that only need to be available on demand go in `VOCAB_CATALOG` in `js/config.js` instead.

## ⚠ Known limitations

- The JSON-LD reader in `js/jsonld.js` is for visualising and editing. Remote `@context` URLs other than schema.org are fetched if they allow CORS; the rete engine reads inline contexts only.
- Editing in the Turtle view regenerates the JSON-LD from the triples (prefixes are kept; term aliases and key order are not).
- The box diagram shows at most 600 nodes; hide types in the sidebar for larger graphs.
- Shared sessions use one password for everyone; names are chosen, not verified. The server records the signed-in name with every change, but anyone with the password can pick any name.
- `visualize_jsonld.py` is the original generator of a standalone HTML page and is not used by the app.

## 🛠 Dependencies (CDN)

- [Graphology](https://graphology.github.io/) 0.25.4 and [Sigma.js](https://www.sigmajs.org/) 2.4.0 (jsDelivr)
- [CodeMirror](https://codemirror.net/5/) 5.65.16 and add-ons (cdnjs)
- [rete-graph](https://www.npmjs.com/package/rete-graph) 0.7.11 (jsDelivr, loaded on demand)
- [@mcp-b/global](https://github.com/WebMCP-org/npm-packages) 6.2.0 (jsDelivr, only if the user connects the MCP-B bridge)
- Collaboration server only (npm, pinned in `server/package.json`): [Yjs](https://yjs.dev) 13.6, y-websocket 3.1, y-protocols, ws, [@huggingface/hub](https://github.com/huggingface/huggingface.js), and esbuild (bundles Yjs for the browser when the server starts)

## 📄 License

MIT

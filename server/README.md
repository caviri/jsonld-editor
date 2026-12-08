# Collaboration server

Serves JSON-LD Explorer and lets several people edit the same documents at
once. It is optional: the editor itself stays a static site, and works alone
on GitHub Pages or any file server. When this server serves it, the page signs
people in and turns into a shared editor.

| What | How |
| --- | --- |
| Sign-in | One shared password (`EDITOR_PASSWORD`). Each person chooses a name and a colour; the server signs a token (HMAC, `SESSION_DAYS` long) and attributes every change to that name. |
| Live editing | [Yjs](https://yjs.dev) over WebSocket (`/ws/<document>`). The graph is shared node by node, property by property (`collab/model.js`): two people editing the same node merge, and the result is always valid JSON-LD. |
| Presence | Who is online, the nodes each one selects and the place each one edits in the source (Yjs awareness). |
| Attribution | Every change carries a log entry: who, when, how (source, workbench, AI agent, undo, revert…), and the nodes before and after. The server writes it to `history.jsonl` under the **signed-in** name, whatever the browser claims. |
| Versions | Saved by hand (label and note) or automatically every `AUTO_VERSION_MINUTES` of activity; compared and restored from the 👥 Team tab. |
| Version control | With `HF_TOKEN` and `HF_DATASET`, the documents, their history and versions are committed to a Hugging Face dataset (one file per node too, so each node has its own history on the Hub), and read back when the server starts on an empty disk. |

## Run it

```bash
cd server
npm ci
EDITOR_PASSWORD=change-me npm start      # http://localhost:7860
```

Or with Docker, from the repository root:

```bash
docker build -t jsonld-editor .
docker run -p 7860:7860 -e EDITOR_PASSWORD=change-me -v jsonld-data:/data jsonld-editor
# or: docker compose up -d   (reads EDITOR_PASSWORD from .env)
```

Released images: `docker run -p 7860:7860 -e EDITOR_PASSWORD=change-me ghcr.io/caviri/jsonld-editor:latest`.

## Use it from the static editor

The server does not have to serve the editor. Open the editor anywhere it is
published as a static site (GitHub Pages…), choose **👥 Together**, and paste
this server's address (`https://you-jsonld-editor.hf.space`, or the Space's
page on huggingface.co). You choose a name and enter the password, and the
page becomes the shared editor. The address is remembered in that browser;
**⋯ → Leave this server** goes back to editing alone.

- A link can carry the address: `https://caviri.github.io/jsonld-editor/?server=https://you-jsonld-editor.hf.space/&doc=main`.
  A browser that has not used that server before asks the person first. The
  invite links the editor makes have this form.
- The code always comes from the static site, never from the server; the
  session token of one server is never sent to another.
- `SERVE_APP=false` makes the server a relay only: no editor files, just a
  page with its address and a link to `EDITOR_URL`.
  `node scripts/deploy-space.mjs you/relay --relay --allow-origins https://you.github.io`
  deploys exactly that to a Space: only the server (`deploy/relay/Dockerfile`),
  none of the editor's files, with `SERVE_APP=false` and `ALLOW_ORIGINS` set.
- `ALLOW_ORIGINS` limits which sites may connect (default: any; the password
  is what protects the documents).
- A Space must be **public** to be reached from another site (a private Space
  asks for a Hugging Face sign-in first); the password still protects it. An
  https page needs an https server (`localhost` is the exception).

## Rooms and invitations

A room is a shared document. **👥 Team → Rooms** (or 🚪 in the session bar)
lists every room with the people editing in it right now, and has **＋ New
room**, **Join** and **Invite**. There are three ways to invite:

| Way | Who | What they need |
| --- | --- | --- |
| **Online now** | People editing another room | Nothing: they see "Alice invites you to …" with a Join button. |
| **A link** | Anyone | The password, sent apart from the link. |
| **A guest link** | Anyone | Nothing. No password, **that room only**, valid 1 hour to 30 days. |

A guest cannot list, open, create, rename or delete other rooms, and cannot
make guest links. A guest's access ends when the link expires. Guest links are
signed, not stored: to end them all early, change `EDITOR_PASSWORD` (this
signs everyone out). The server log says who made each guest link.

## Deploy to a Hugging Face Space

```bash
cd server && npm ci
HF_TOKEN=hf_... node scripts/deploy-space.mjs you/jsonld-editor \
    --password "a good one" \
    --dataset you/jsonld-documents --dataset-token hf_...
```

This creates (or updates) a Docker Space with the app, sets the
`EDITOR_PASSWORD` secret and connects the dataset. `--dry-run` lists what it
would do. A free Space loses its disk when it restarts or sleeps: with a
dataset, the documents come back from it; without one, attach persistent
storage (`/data`) or expect a fresh start. Without either, a person whose
browser still has the document can put it back (👥 Team → *Put my copy back*).

The release workflow can deploy on every release: set the repository variable
`HF_SPACE` (e.g. `you/jsonld-editor`) and the secret `HF_TOKEN`; optionally
the variable `HF_DATASET`, and the secrets `HF_DATASET_TOKEN` and
`EDITOR_PASSWORD`.

## Settings

All settings are environment variables (on a Space: *Settings → Variables and
secrets*; keep the password and tokens as **secrets**).

| Variable | Default | Meaning |
| --- | --- | --- |
| `EDITOR_PASSWORD` | generated, printed in the log | The password people enter. Changing it signs everyone out. |
| `ALLOW_NO_PASSWORD` | `false` | `true`: no password at all (only on a private network). |
| `SESSION_SECRET` | — | Extra key for the sign-in tokens. Changing it signs everyone out. |
| `SESSION_DAYS` | `7` | How long a sign-in lasts. |
| `APP_TITLE` | `JSON-LD Explorer` | Title on the sign-in screen. |
| `PORT`, `HOST` | `7860`, `0.0.0.0` | Where to listen. |
| `DATA_DIR` | `/data` on a Space, else `server/.collab-data` | Where documents live. |
| `DEFAULT_DOC` | `main` | Document created on first start (empty: none). |
| `DEFAULT_TEMPLATE` | `ontology` | Its starting content: `ontology`, `skos`, `dataset`, `sample`, `empty`. |
| `MAX_DOCS` | `200` | Documents a server keeps. |
| `MAX_DOC_MB` | `20` | Largest document. |
| `MAX_USERS_PER_DOC` | `50` | People at once in one document. |
| `AUTO_VERSION_MINUTES` | `30` | An automatic version after this much activity (`0`: off). |
| `KEEP_AUTO_VERSIONS` | `48` | Automatic versions kept per document (named ones are always kept). |
| `LOG_KEEP` | `2000` | Log entries kept in the live document; `history.jsonl` keeps all. |
| `TRUST_PROXY` | `true` on a Space | Use `X-Forwarded-For` for the sign-in rate limit. |
| `ALLOW_ORIGINS` | `*` | Sites whose pages may connect (the static editor): `*`, or a list such as `https://caviri.github.io`. The server's own page always may. |
| `SERVE_APP` | `true` | `false`: a relay only; the editor is not served here. |
| `EDITOR_URL` | `https://caviri.github.io/jsonld-editor/` | The static editor the relay page links to. |
| `PUBLIC_URL` | the Space's address, else from the request | This server's address, shown on the relay page. |
| `ALLOW_FRAMING` | `'self' https://huggingface.co https://*.hf.space` | Who may show the app in a frame (CSP `frame-ancestors`). |
| `HF_TOKEN` | — | Token with write access to the dataset. |
| `HF_DATASET` | — | `owner/name` of the dataset to commit to (created if missing). |
| `HF_DATASET_PRIVATE` | `true` | Create the dataset private. |
| `HF_SYNC_MINUTES` | `5` | Minutes between commits (saving a version commits at once). |
| `HF_NODE_FILES` | `true` | Also write one file per node (`docs/<id>/nodes/`). |
| `HF_ENDPOINT` | `https://huggingface.co` | Another Hub. |

## Files

```
DATA_DIR/docs/<id>/
  meta.json           title, created / updated by
  state.bin           the Yjs state (the shared document, its log and provenance)
  document.jsonld     the document as JSON-LD, rewritten on every save
  history.jsonl       every change, one JSON object per line, newest last
  versions/<id>.json  named and automatic versions
  nodes/              one file per node (only in the dataset)
DATA_DIR/trash/       deleted documents
```

## API

All under the page's path; everything but `GET api/collab/config`,
`GET api/status` and `POST api/login` needs `Authorization: Bearer <token>`.

| Request | Does |
| --- | --- |
| `POST api/login` `{ name, password, color? }` or `{ name, invite }` | `{ token, user }` (12 tries per 10 minutes per address); with a guest invitation, `user.scope` is the one room |
| `GET api/docs` | documents, who is in each, templates |
| `POST api/docs` `{ title, id?, template? \| content? \| state? }` | create (`state`: a base64 Yjs update, to restore a document) |
| `PATCH api/docs/<id>` `{ title }`, `DELETE api/docs/<id>` | rename, delete (moved to the trash) |
| `GET api/docs/<id>/jsonld` | the document as JSON-LD |
| `GET api/docs/<id>/history?limit&before&node&user` | the change log, newest first |
| `GET/POST api/docs/<id>/versions`, `GET api/docs/<id>/versions/<vid>` | versions |
| `POST api/docs/<id>/invites` `{ hours }` | a guest invitation `{ invite, expiresAt }` for that room |
| `POST api/docs/<id>/invite` `{ to: [user ids] }` | ask people online in other rooms to come (`{ sent }`) |
| `GET/POST api/sync` | Hugging Face status / commit now |
| `WS ws/<id>?token=` | the y-websocket protocol, plus message type 100: a JSON notice from the server (an invitation) |

## Tests

```bash
npm test             # model, server, Hugging Face sync (in-memory Hub)
npm run test:e2e     # two people in Chrome (puppeteer-core; CHROME_PATH if not found)
```

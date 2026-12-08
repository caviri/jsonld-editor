---
title: JSON-LD Explorer
emoji: 🕸️
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: Edit JSON-LD graphs and ontologies together, live
---

# JSON-LD Explorer — shared editing

Edit a JSON-LD graph or ontology together: everyone signed in sees the others'
changes as they happen, who is looking at which node, and a log of who changed
what and when. Versions can be saved, compared and restored, and each person's
Ctrl+Z undoes only their own changes.

**Joining:** open the Space, choose a name and enter the password you were given.

Source and documentation: <https://github.com/caviri/jsonld-editor>

## Settings (Space → Settings → Variables and secrets)

| Name | Kind | What it does |
| --- | --- | --- |
| `EDITOR_PASSWORD` | secret | The password people enter to join. Changing it signs everyone out. |
| `SESSION_SECRET` | secret | Signs the sign-in tokens (any long random text). |
| `HF_TOKEN` | secret | A token with write access to `HF_DATASET`, for the commits below. |
| `HF_DATASET` | variable | e.g. `you/jsonld-documents`: documents, their history and versions are committed there every few minutes (one file per node too), and read back when the Space starts. |
| `APP_TITLE` | variable | The title on the sign-in screen. |
| `HF_SYNC_MINUTES` | variable | Minutes between dataset commits (default 5). |

A free Space forgets its files when it restarts or sleeps. With `HF_DATASET`
and `HF_TOKEN` set, the documents come back from the dataset; or attach
persistent storage (kept in `/data`). Every other setting is listed in
[server/README.md](https://github.com/caviri/jsonld-editor/blob/main/server/README.md).

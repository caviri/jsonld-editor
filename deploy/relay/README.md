---
title: JSON-LD Explorer relay
emoji: 🔁
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
license: mit
short_description: Collaboration relay for the JSON-LD editor
---

# JSON-LD Explorer — collaboration relay

This Space is only the relay for live editing: sign-in, rooms and the Yjs
WebSocket. The editor is not here. Open the static editor, choose
**👥 Together** and paste this Space's address; you choose a name and enter
the password next.

Source and documentation: <https://github.com/caviri/jsonld-editor>

## Settings (Space → Settings → Variables and secrets)

| Name | Kind | What it does |
| --- | --- | --- |
| `EDITOR_PASSWORD` | secret | The password people enter to join. Changing it signs everyone out and ends every guest link (those that can edit and those that can only look). |
| `SERVE_APP` | variable | `false`: relay only. |
| `ALLOW_ORIGINS` | variable | The sites whose pages may connect, e.g. `https://caviri.github.io`. |
| `EDITOR_URL` | variable | The static editor this Space's page links to. |
| `HF_TOKEN` | secret | A token with write access to `HF_DATASET`. |
| `HF_DATASET` | variable | e.g. `you/jsonld-documents`: documents, history and versions are committed there and read back when the Space starts. |

A free Space forgets its documents when it restarts or sleeps, unless
`HF_DATASET` and `HF_TOKEN` are set or persistent storage is attached. Every
other setting is in
[server/README.md](https://github.com/caviri/jsonld-editor/blob/main/server/README.md).

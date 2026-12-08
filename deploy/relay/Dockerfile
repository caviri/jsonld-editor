# The collaboration server as a relay only: sign-in, rooms, the Yjs WebSocket.
# No editor files: people open the static editor (GitHub Pages…) and paste this
# server's address in 👥 Together. Written to a Space by
#   node server/scripts/deploy-space.mjs owner/space --relay
# or built from the repository root:
#   docker build -f deploy/relay/Dockerfile -t jsonld-relay .
# Settings are environment variables: see server/README.md.

FROM node:22-alpine AS deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7860 \
    DATA_DIR=/data \
    SERVE_APP=false
WORKDIR /app
COPY --from=deps --chown=node:node /app/server/node_modules server/node_modules
COPY --chown=node:node server/package.json server/index.js server/
COPY --chown=node:node server/src server/src
# The shared document model (JSON-LD <-> Yjs) is used by the server too.
COPY --chown=node:node collab/model.js collab/model.js
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -qO- "http://127.0.0.1:${PORT}/api/status" >/dev/null || exit 1
CMD ["node", "server/index.js"]

# JSON-LD Explorer with live collaboration.
#
#   docker build -t jsonld-editor .
#   docker run -p 7860:7860 -e EDITOR_PASSWORD=change-me -v jsonld-data:/data jsonld-editor
#
# The same image runs as a Hugging Face Docker Space (port 7860, user 1000).
# Settings are environment variables: see server/README.md.

FROM node:22-alpine AS deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
LABEL org.opencontainers.image.title="JSON-LD Explorer" \
      org.opencontainers.image.description="Edit JSON-LD graphs and ontologies together, live, with history and versions." \
      org.opencontainers.image.source="https://github.com/caviri/jsonld-editor" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7860 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=deps --chown=node:node /app/server/node_modules server/node_modules
COPY --chown=node:node server/package.json server/index.js server/
COPY --chown=node:node server/src server/src
COPY --chown=node:node index.html LICENSE ./
COPY --chown=node:node css css
COPY --chown=node:node js js
COPY --chown=node:node data data
COPY --chown=node:node widgets widgets
COPY --chown=node:node collab collab
# The node user is uid 1000, as Hugging Face Spaces expect. /data holds the
# documents (mount a volume, or attach persistent storage on a Space).
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD wget -qO- "http://127.0.0.1:${PORT}/api/status" >/dev/null || exit 1
CMD ["node", "server/index.js"]

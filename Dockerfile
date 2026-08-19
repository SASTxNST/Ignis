# syntax=docker/dockerfile:1

# ============================================================
# Ignis — single-service image.
#
# The backend serves both the REST API and the built React SPA from one
# origin, so the frontend's relative "/api" base resolves with no proxy and
# no CORS configuration.
# ============================================================

# ---- Build stage -------------------------------------------------------
# Dev dependencies are required here, not just for convenience: physics-engine
# publishes `main: dist/index.js` and builds it via its `prepare` hook, and npm
# SKIPS `prepare` when installing with --omit=dev. A production-only install
# therefore yields "Cannot find module '@ignis/physics-engine'". Build with the
# full dependency tree, then prune.
FROM node:20-alpine AS build

WORKDIR /app

# Sources are copied BEFORE install on purpose. physics-engine's `prepare`
# hook runs `tsc` during `npm ci`, so the source tree and tsconfig must
# already be present — installing manifests alone makes tsc fail with no
# inputs. This costs dependency-layer caching but is the only ordering that
# works with a `prepare`-built workspace package.
COPY . .

RUN npm ci

# `prepare` has already built physics-engine; build the consumers.
RUN npm run build --workspace=backend \
 && npm run build --workspace=frontend

# Drop dev dependencies from the tree we ship.
#
# --ignore-scripts is required, not cosmetic: `npm prune` re-runs the `prepare`
# lifecycle hook, and physics-engine's `prepare` is `tsc` — which prune is in
# the middle of deleting. Without this the step dies with
# "sh: tsc: command not found" and fails the build.
RUN npm prune --omit=dev --ignore-scripts


# ---- Runtime stage -----------------------------------------------------
FROM node:20-alpine AS runtime

ENV NODE_ENV=production
ENV PORT=4000
# Where the backend looks for the built SPA (see backend/src/server.ts).
ENV FRONTEND_DIST=/app/frontend/dist

WORKDIR /app

# Run unprivileged. The node image ships a `node` user for exactly this.
USER node

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/physics-engine/package.json ./physics-engine/
COPY --from=build --chown=node:node /app/physics-engine/dist ./physics-engine/dist
COPY --from=build --chown=node:node /app/backend/package.json ./backend/
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
COPY --from=build --chown=node:node /app/frontend/dist ./frontend/dist

EXPOSE 4000

# The server already handles SIGTERM/SIGINT and drains in-flight requests,
# so run it directly rather than under a shell that would swallow signals.
CMD ["node", "backend/dist/server.js"]

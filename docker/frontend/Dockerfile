# syntax=docker/dockerfile:1

ARG HELM_COMMIT=05a11642ef1e509bcdb920bfae75e18c26c4f15e
ARG HELM_VERSION=0.2.3

FROM node:22.18-bookworm-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e AS deps
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
WORKDIR /app
COPY . .
RUN npm run build

# Development target: Vite serves the source with hot reload. Compose mounts the
# working tree over /app and keeps this image's node_modules in an anonymous
# volume, so edits on the host are picked up without rebuilding.
FROM deps AS dev
WORKDIR /app
COPY . .
ENV NODE_ENV=development \
    HOST=0.0.0.0 \
    PORT=8080
EXPOSE 8080
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "8080"]

FROM node:22.18-bookworm-slim@sha256:752ea8a2f758c34002a0461bd9f1cee4f9a3c36d48494586f60ffce1fc708e0e AS runtime
ARG HELM_COMMIT
ARG HELM_VERSION
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    HELM_COMMIT=${HELM_COMMIT} \
    HELM_VERSION=${HELM_VERSION} \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared

LABEL org.opencontainers.image.title="Helm Wallet" \
      org.opencontainers.image.description="Helm wallet frontend and same-origin gateway" \
      org.opencontainers.image.source="https://github.com/snakedye/helm-wallet" \
      org.opencontainers.image.revision="${HELM_COMMIT}" \
      org.opencontainers.image.version="${HELM_VERSION}" \
      org.opencontainers.image.licenses="UNLICENSED"

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "server/index.ts"]

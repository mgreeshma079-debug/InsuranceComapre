# syntax=docker/dockerfile:1
# notification-service (Node/Express). Build from the REPO ROOT (npm workspace + @insure/common):
#   docker build -f services/notification-service/Dockerfile -t <dockerhub-user>/insurecompare-notification-service .
FROM node:24-alpine

# HOST=0.0.0.0 so other containers on the compose network can reach it (native dev keeps 127.0.0.1).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8104

WORKDIR /app

# Workspace manifests + lockfile first, so the npm layer stays cached until dependencies change.
COPY package.json package-lock.json ./
COPY libs/node-common/package.json libs/node-common/
COPY services/api-gateway/package.json services/api-gateway/
COPY services/user-service/package.json services/user-service/
COPY services/catalog-service/package.json services/catalog-service/
COPY services/payment-service/package.json services/payment-service/
COPY services/notification-service/package.json services/notification-service/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --ignore-scripts --workspace=services/notification-service && npm cache clean --force

COPY libs/node-common libs/node-common
COPY services/notification-service/src services/notification-service/src

# Run as non-root (the image's built-in "node" user).
# data/ (SQLite) is mounted as a volume by docker-compose.yml.
RUN mkdir -p services/notification-service/data && chown node:node services/notification-service/data
USER node
WORKDIR /app/services/notification-service

EXPOSE 8104
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8104/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]

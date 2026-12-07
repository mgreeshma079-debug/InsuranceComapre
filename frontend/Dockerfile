# syntax=docker/dockerfile:1
# frontend (React + Vite). Build from the REPO ROOT (npm workspace):
#   docker build -f frontend/Dockerfile -t <dockerhub-user>/insurecompare-frontend .
# Stage 1 builds the static SPA; stage 2 serves it with nginx, which also proxies /api to the gateway,
# so the browser sees one origin and the SameSite=Strict refresh cookie keeps working (same as the Vite dev proxy).

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY libs/node-common/package.json libs/node-common/
COPY services/api-gateway/package.json services/api-gateway/
COPY services/user-service/package.json services/user-service/
COPY services/catalog-service/package.json services/catalog-service/
COPY services/payment-service/package.json services/payment-service/
COPY services/notification-service/package.json services/notification-service/
COPY frontend/package.json frontend/
RUN npm ci --workspace=frontend
COPY frontend frontend
RUN npm run build -w frontend

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1

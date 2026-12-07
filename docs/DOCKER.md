# Running InsureCompare in Docker

Each microservice has its own `Dockerfile` (`services/<name>/Dockerfile`, `frontend/Dockerfile`), and
`docker-compose.yml` at the repo root builds, pushes and runs the whole application.

## Images

| Image | Base | Port in container | Writable volume |
|---|---|---|---|
| `insurecompare-auth-service` | python:3.13-slim | 8001 | `data/` (SQLite), `keys/` (RSA signing keys, generated on first start) |
| `insurecompare-quote-service` / `-policy-service` / `-claims-service` / `-rag-service` | python:3.13-slim | 8002 / 8003 / 8004 / 8005 | `data/` |
| `insurecompare-user-service` / `-catalog-service` / `-payment-service` / `-notification-service` | node:24-alpine | 8101 / 8102 / 8103 / 8104 | `data/` |
| `insurecompare-api-gateway` | node:24-alpine | 8080 | none (stateless) |
| `insurecompare-frontend` | nginx-unprivileged (multi-stage Vite build) | 8080 | none |

* The build context is always the **repo root**, because the services import the shared `libs/`.
* Every image runs as a non-root user and has a `HEALTHCHECK` against `/health`.
* `.dockerignore` keeps `.env`, keys, `*.pem`, SQLite files, `node_modules` and `.venv` out of every image.
  Secrets reach the containers **only** as environment variables at run time. They are never baked into an image, so the images can be pushed to a public repository.
* The frontend's nginx serves the SPA and proxies `/api` to `api-gateway:8080`, so the browser uses a single
  origin and the SameSite=Strict refresh cookie keeps working.

## Configuration

Compose reads `.env` from the repo root (created by `npm run setup`). Docker-specific variables:

| Variable | Default | Purpose |
|---|---|---|
| `DOCKERHUB_USER` | `insurecompare` | Docker Hub namespace for the image names |
| `IMAGE_TAG` | `latest` | tag to build, push and run |
| `FRONTEND_HOST_PORT` | `5173` | host port of the app |
| `GATEWAY_HOST_PORT` | `8080` | host port of the gateway (bound to 127.0.0.1 only) |

The `*_URL` values in `.env` are for native dev. Compose overrides them with container DNS names
(`http://auth-service:8001`, ...). Each container receives only the variables it needs. For example, only rag-, claims- and
user-service get the `AZURE_AI_*` key.

## Build → push → deploy

```bash
docker login                                   # once, with your Docker Hub account / access token
npm run docker:build                           # = docker compose build   (11 images)
npm run docker:push                            # = docker compose push    -> hub.docker.com/<DOCKERHUB_USER>/insurecompare-*
npm run docker:up                              # = docker compose up -d   -> http://localhost:5173
docker compose ps                              # all should be "healthy"
npm run e2e                                    # full customer journey through the gateway on :8080
npm run docker:logs                            # follow logs
npm run docker:down                            # stop (add -v to also delete the data volumes)
```

Release a versioned build: `IMAGE_TAG=1.0.0 docker compose build && IMAGE_TAG=1.0.0 docker compose push`.

### CI: GitHub Actions → Docker Hub

`.github/workflows/docker-publish.yml` runs every unit test, then builds all 11 images in parallel (the list comes from
`services.json`). Pull requests only build. Pushes to `main` publish `:latest`, `:main` and `:sha-<short>`, and a `v1.2.3` tag
publishes `:1.2.3` and `:1.2`. One-time setup in the GitHub repo (Settings → Secrets and variables → Actions):

| Kind | Name | Value |
|---|---|---|
| Variable | `DOCKERHUB_USERNAME` | your Docker Hub user/org (same as `DOCKERHUB_USER` locally) |
| Secret | `DOCKERHUB_TOKEN` | Docker Hub access token, Read & Write (hub.docker.com → Account settings → Personal access tokens) |

Cut a release with `git tag v1.0.0 && git push origin v1.0.0`, then deploy it with `IMAGE_TAG=1.0.0 docker compose pull`.

### Deploy on another machine (no source code needed)

Copy `docker-compose.yml` and a `.env` that contains at least `DOCKERHUB_USER`, `INTERNAL_SERVICE_TOKEN`, and the
bootstrap/Azure values. Then run:

```bash
docker compose pull
docker compose up -d --no-build
```

> Stop the native stack (`npm run dev`) first. It uses the same host ports, 5173 and 8080.

## Data

Each service keeps its own SQLite DB in its own named volume (`insurecompare_auth-data`, `insurecompare_quote-data`, ...),
which preserves the database-per-service rule. The auth-service signing keys live in `insurecompare_auth-keys`. Deleting
that volume invalidates every issued token. `docker compose down -v` wipes everything.

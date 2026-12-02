# InsureCompare

A Policy-Bazaar style insurance aggregator. Users compare health, life, motor and travel quotes, buy and pay for a policy, and file claims. Agents and admins review and settle those claims.

The system has 9 microservices (Node.js + FastAPI) and a React front end. Everything runs natively on localhost.

## Quick start (Windows / macOS / Linux)
Prerequisites: Node 22.13+ and Python 3.11+.
```
npm run setup     # .env with random secrets, Python venv + deps, npm install
npm run dev       # starts all 9 services + React app in one terminal
```
Open http://localhost:5173. The admin and agent logins (for the Claims Desk) are in `.local-credentials.txt`.
Test cards: `4111 1111 1111 1111` is approved and `4000 0000 0000 0002` is declined.

| Command | What it does |
|---|---|
| `npm run health` | status table of every service |
| `npm test` / `npm run test:svc -- payment-service` | unit tests (node:test + pytest) |
| `npm run e2e` | full journey through the gateway: register → quote → buy → pay → KYC → claim → approve → settle |
| `npm run dev -- auth-service quote-service` | start only some services |

## Services and language choice
| Service | Lang | Port | Why this language |
|---|---|---|---|
| api-gateway | Node/Express | 8080 | I/O-bound proxy, JWT/JWKS verification, rate limiting |
| auth-service | FastAPI | 8001 | crypto (RS256 JWT, scrypt), strict validation |
| quote-service | FastAPI | 8002 | premium rating maths; later ML pricing |
| policy-service | FastAPI | 8003 | domain rules for issuing and managing policies |
| claims-service | FastAPI | 8004 | fraud scoring; later ML models |
| user-service | Node | 8101 | simple profile/KYC CRUD |
| catalog-service | Node | 8102 | read-heavy product catalog |
| payment-service | Node | 8103 | payment-gateway SDKs are Node-first; idempotency |
| notification-service | Node | 8104 | async fan-out (email/SMS/in-app) |
| frontend | React + Vite | 5173 | SPA; proxies `/api` to the gateway |

Each service owns its own SQLite DB in `services/<name>/data/`.

## How it was built
1. **Architecture**: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) covers services, data ownership, authN/authZ, flows and state machines.
2. **Context**: [CLAUDE.md](CLAUDE.md) holds the rules, layout, commands and conventions that a coding agent reads first.
3. **Harness engineering**: [.claude/](.claude/) contains:
   - permission rules plus PreToolUse guard hooks (authorization)
   - PostToolUse syntax checks plus a Stop gate that runs the tests of the touched services (verification)
   - a SessionStart status hook (context)
   - subagents `security-reviewer` and `microservice-builder`
   - skills `verify-stack` and `add-endpoint`
4. **Microservices**: the 9 services plus the React app above, with unit tests and an end-to-end test.

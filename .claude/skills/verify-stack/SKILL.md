---
name: verify-stack
description: Full verification of the InsureCompare application - unit tests for all 9 services, frontend build, live health check and the end-to-end customer journey. Use before saying a feature is done or when the user asks whether everything works.
---

# Verify the whole stack

Run these in order and stop at the first failure. Report the exact output of the failing step.

1. Unit tests (all services): `npm test`
2. Frontend production build: `npm run build:frontend`
3. Is the stack running? `npm run health`
   - If services are DOWN, start them in the background with `npm run dev`, then re-run `npm run health` until all are UP.
4. End-to-end journey through the gateway: `npm run e2e`
   It covers register → quote → policy → declined + successful payment → KYC → claim → agent approve → admin settle, and checks that unauthorized access is denied.

Report back a short table (step, result). Do not claim success for a step you did not run.

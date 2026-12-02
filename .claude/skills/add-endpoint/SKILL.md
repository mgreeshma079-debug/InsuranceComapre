---
name: add-endpoint
description: Checklist for adding a new API endpoint to an InsureCompare microservice end to end (service route, authorization, gateway exposure, frontend call, tests). Use when the user asks for a new feature that needs a backend API.
---

# Add an endpoint

1. **Find the owner.** Which service owns the data? Check `services.json` and the table in `docs/ARCHITECTURE.md` §3. Never put the route in a service that doesn't own the data.
2. **Implement it in the owning service.**
   - Node: in `src/app.js`, add `app.<method>(path, requireUser | requireRole(...), handler)` and validate the body with `validate(zodSchema.strict(), req.body)`.
   - Python: in `app/main.py`, use a pydantic model with `ConfigDict(extra="forbid")` and `Depends(require_user | require_roles(...))`.
   - Ownership check: return 404 on mismatch. Staff use `is_staff` / `isStaff`.
3. **Gateway.** Is the prefix already routed in `services/api-gateway/src/app.js` `ROUTES`? Choose the auth mode: `optional` or `required`.
4. **Update the authorization table** in `docs/ARCHITECTURE.md` §4.
5. **Tests.** Add a happy path plus: no internal token → 401, other user → 404, wrong role → 403, extra field → 422.
6. **Frontend (if needed).** Call `api('/<prefix>/...')` from `frontend/src/api.js`. Never send prices or amounts from the client.
7. **Run** `npm run test:svc -- <service>`, then use the `security-reviewer` subagent on the changed route.

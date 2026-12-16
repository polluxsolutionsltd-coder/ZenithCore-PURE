# ZenithCore API – integration guide

The ZenithCore screens use this API and nothing else, so anything a user can do on screen, an integration can do through the API, under the same rules, permissions, signatures and audit trail.

| What | Where |
|---|---|
| Full reference, by area, with who may call each operation | [`reference.md`](reference.md) |
| Machine-readable description (OpenAPI 3.1) | [`openapi.json`](openapi.json), also served by every server at `/api/openapi.json` |
| Browsable reference on a running server | `/api-docs.html` |

All three are generated from the running code (`npm run docs:api`). A test fails if a route is added or changed without updating them.

**Who may call each operation** was found by calling it as every role on a test database. Some operations show *signed-in users; the service checks the role, organisation and workflow step against the record*. For these, the decision depends on the record as well as the role. For example, a payment request can only be approved by the approver of its own ministry, and only while it is at that step.

## Basics

- **Format:** JSON over HTTPS.
  - Amounts are numbers in the currency's units with at most two decimals. Dates are `YYYY-MM-DD`; timestamps are ISO 8601 in UTC.
  - Text fields accept Arabic, English and French.
  - Lists that can be downloaded accept `?format=csv`. The reference marks them.
- **Errors:** `{ "error": "<code>", "details": { … } }`, with an HTTP status:

| Status | Meaning |
|---|---|
| 400 | The request is not valid |
| 401 | Not signed in, or the session has ended |
| 403 | This role, organisation or step may not do this |
| 404 | Not found, or outside your scope |
| 409 | Refused by a business rule: funds, limits, state |
| 413 | The request body is too large |
| 423 | The account is locked for a time after repeated failed sign-ins (`auth.locked`) |
| 429 | Too many requests (public operations and interface clients) |

  The code is stable, for example `commitment.insufficient_funds`, so integrations should branch on it. The screens turn codes into Arabic, English or French messages using `details`.
- **Tracing:** every response carries `x-correlation-id`. Send your own value to follow a call through the logs and the audit trail.
- **Server time and logs:** the server writes structured logs with the correlation id. Ask the administrator for the log entries of a failed call by its id.

## Signing in

```bash
curl -s https://fmis.example.gov.sy/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"username":"su.health","password":"…"}'
# → { "token": "eyJ…", "user": { … } }
```

The token goes in `Authorization: Bearer <token>`.
- **Lifetime:** 8 hours by default (`JWT_TTL_SECONDS`).
- **Ended early by:**
  - *sign out everywhere*
  - the account being deactivated
  - a change of role or organisation
  - a reset of two-step sign-in

**Two-step sign-in.** When the account has it on, the first call returns `{ "mfaRequired": true, "mfaToken": "…" }` instead of a token. Complete the sign-in with:

```bash
curl -s …/api/auth/login/second-step -H 'content-type: application/json' -d '{"mfaToken":"…","code":"123456"}'
```

Roles that must use two-step sign-in, password rules and lockout are set in the SECURITY rule. Repeated failures lock the account for a time (`423 auth.locked`, with the time it ends). The second-step token lasts five minutes.

## A first integration: a payment request

```bash
TOKEN=…   # from the sign-in above
# 1. create the request (a draft)
curl -s …/api/documents -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{
  "budgetLineId": "0203-01-2221", "amount": 1250000, "description": "Medicines for Damascus Hospital",
  "supplierName": "Al-Sham Medical Supplies", "supplierIban": "SY…",
  "clientRef": "a7f3c2e0-2f7b-4d8e-9c55-0b1d4f6e9a21" }'
# → { "id": 41, "ref": "PR-2027-000041" }

# 2. submit it to the approval chain
curl -s …/api/documents/41/submit -X POST -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}'

# 3. follow it: status, checks, history, signatures, payment order
curl -s …/api/documents/41 -H "authorization: Bearer $TOKEN"
```

**Safe retries.** `clientRef` is a key you choose: 8–64 letters, digits or hyphens; a UUID is a good choice. If the same user sends the same `clientRef` again, for example after a lost connection, the request already created is returned and no second one is made. The test suite runs these steps on every change.

## Interfaces with other systems

Inbound interfaces, such as personnel records from the civil service system (`POST /api/v1/moad/personnel`), use API keys rather than user sign-in.

- **API key:** sent as the `x-api-key` header. Each key is limited to named scopes and a rate per minute. Only its hash is stored. Today the key for the civil service interface is set at installation (`MOAD_API_KEY`, `MOAD_RATE_PER_MINUTE`). A screen for issuing and revoking keys is planned for the implementation phase.
- **Idempotency-Key (required):** a header of 8–128 characters.
  - The same key with the same body returns the first answer again, marked with the `idempotent-replay: true` header.
  - The same key with a different body is refused with `409 integration.idempotency_conflict`.
- **Message log:** every message is recorded with its payload, attempts, outcome and duration. Treasury and the administrator see it in *Integration*, and failed messages can be retried there.

Outbound payment instructions to the Central Bank are sent by the system itself and are not part of this API. In the demonstration they go to the Central Bank **sandbox**, not to a live bank.

## Signatures and the audit trail

Decisions are signed with the user's Ed25519 key: approvals, visas, authorisations, awards, variations, acceptances, enactments and terminations. Every change is written to a hash-chained audit trail. Through the API:

| Operation | What it returns |
|---|---|
| `GET /api/documents/{id}/signatures` | The signatures on a payment request, each verified |
| `GET /api/signatures/verify` | Verification of every signature (auditor, administrator) |
| `GET /api/audit/verify` | Verification of the whole audit chain (auditor, administrator) |

## Public operations

The operations under `/api/public/` need no sign-in. They are limited per address: 10 submissions an hour by default (`PUBLIC_SUBMISSIONS_PER_HOUR`), and 60 an hour for code checks and status checks. They cover:
- the published budget and contract awards
- checking a printed form's or receipt's code
- help-desk enquiries

They never return bank details or personal data.

## Versioning

- **The `/api/` operations** follow the screens. They change only by addition: a new field or a new operation. A field is never renamed or removed without a deprecation note in the release notes.
- **Interfaces with other systems** are versioned in the path (`/api/v1/…`). A new version will run alongside the old one for an agreed period.

The OpenAPI description carries the server's version.

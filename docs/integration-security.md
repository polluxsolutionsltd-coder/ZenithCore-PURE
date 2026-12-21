# Integration security and interface catalogue (RFP 2.17)

This note covers how partner systems connect to ZenithCore, and lists the interfaces of RFP 2.17.4
with what exists today and what is still to be agreed with each counterpart.

## 1. One governed API layer (2.17.1)

All partner traffic goes through the API gateway in `apps/api/src/modules/integration/gateway.service.ts`:

| Control | How |
|---|---|
| Authentication | OAuth 2.0 client credentials token, or an API key; only SHA-256 hashes of keys are stored |
| Authorisation | Scopes per client (`moad.personnel.write`, `transparency.read`, `revenue.write`, …); a token carries only the scopes asked for |
| Rate limiting / throttling | Fixed window per client (`rate_per_minute`); `429` with `retryAfterSeconds` |
| Logging | Every message in and out is kept in `integration_messages` with its correlation ID, status, timing and error; console at *Integration* |
| Idempotency | Inbound writes require `Idempotency-Key`; a replay returns the stored answer, a different body with the same key is refused (`409`) |
| Reliability (2.17.6) | Outbound messages retry with exponential backoff and end in a dead-letter state an operator can retry; failures raise alerts |
| Versioning | `api-version` header on every `/api/v1/` answer; see §4 |

## 2. Authentication (2.17.3)

### OAuth 2.0 client credentials

```
POST /api/oauth/token
Authorization: Basic base64(client_id:client_secret)        (or form fields client_id, client_secret)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&scope=transparency.read
```

Answer (`Cache-Control: no-store`):

```json
{ "access_token": "…", "token_type": "Bearer", "expires_in": 900, "scope": "transparency.read" }
```

The token lasts 15 minutes and is then sent as `Authorization: Bearer …`. It is refused as a user
session, and it stops working at once when the client's key is rotated or the client is deactivated.
An API key in `x-api-key` is still accepted for counterparts that cannot use OAuth.

OpenID Connect for user federation is not part of this version: users sign in with ZenithCore
accounts and a second factor. If the Government chooses a national identity provider, federation
is to be agreed with it.

### Mutual TLS

TLS ends at the reverse proxy, which checks the partner's client certificate against the partners'
certificate authority and passes the result to the application. With `MTLS_REQUIRED=1` (and
`TRUST_PROXY=1`) a partner request without a verified certificate is refused, and a client with a
registered certificate fingerprint must present that certificate.

nginx, on the partner listener:

```nginx
ssl_client_certificate /etc/zenithcore/partners-ca.pem;
ssl_verify_client      on;
ssl_protocols          TLSv1.2 TLSv1.3;
location /api/ {
    proxy_set_header X-Client-Cert-Verified     $ssl_client_verify;
    proxy_set_header X-Client-Cert-Fingerprint  $ssl_client_fingerprint;   # SHA-1 by default; use a SHA-256 map
    proxy_set_header X-Forwarded-Proto          $scheme;
    proxy_pass http://127.0.0.1:8080;
}
```

The proxy must strip any `X-Client-Cert-*` headers sent by the client (the `proxy_set_header`
lines above overwrite them). An administrator registers each client's certificate fingerprint
under *Integration → Clients* (`POST /api/integration/clients/:id/certificate`).

### Key rotation

Policy: every key is rotated at least every `API_KEY_ROTATION_DAYS` days (90 by default; the RFP
leaves the figure to the Employer). *Integration → Clients* shows each key's age and flags
rotation due. Rotating (`POST /api/integration/clients/:id/rotate`, administrators only, audited)
shows the new key once; the old key keeps working for `API_KEY_OVERLAP_DAYS` (7 by default) so the
partner can switch without downtime, and tokens issued under the old key stop at once.

In production, keys and secrets live in the hosting vault and are passed to the application as
environment variables; none is stored in the code or the database in clear.

## 3. Formats (2.17.2)

REST over HTTPS (TLS 1.2 or higher) with JSON; UTF-8 text; ISO 8601 dates and times; amounts with
their ISO 4217 currency code. Payments to the Central Bank of Syria use ISO 20022 (`pacs.008`
credit transfers, `pacs.002` status reports). SOAP is not used.

## 4. Versioning (2.17.7)

The partner API follows semantic versioning. `GET /api/v1/meta` gives the current version, the
minor versions served together (the two most recent) and the deprecation window (12 months). A
client may ask for a version with `Accept-Version`; a version no longer served is refused with
`406` and the list of supported versions. Breaking changes take a new major path (`/api/v2/`).

## 5. Interface catalogue (2.17.4)

To be completed on the Annex D template of the bidding package once it is obtained. Status today:

| # | Counterpart | Direction and content | Status in ZenithCore |
|---|---|---|---|
| a | MoAD personnel registry | In: personnel records (`POST /api/v1/moad/personnel`); matching against payroll | **Working** with a sample registry; message format to be confirmed with MoAD |
| b | Central Bank of Syria – SYGS (RTGS/FPS planned) | Out: ISO 20022 `pacs.008` payments; in: `pacs.002` status, returns; bank statements for reconciliation | **Working against the CBS sandbox**; production link subject to CBS specifications and certification |
| c | Customs – ASYCUDA | In: assessed and paid customs duties by declaration (office, declarant, tax code, amount, receipt), daily; out: acknowledgements | **Specified, not built**: maps onto the revenue import (`/api/v1/revenue/payment-orders` with source `ASYCUDA`) and the revenue codes; message format to be agreed with Customs (ASYCUDA World offers XML exports and web services) |
| d | Tax administration systems | In: taxpayer register and tax payments; out: payment orders collected by banks | **Partly working**: bank payment orders import with revenue codes; taxpayer register interface to be specified with the General Commission for Taxes |
| e | Mobile money and state-bank channels (incl. ShamCash) | Out: salary and pension credits per bank or wallet; in: payment confirmations | **Working as files** (net pay per bank or wallet); online channel API to be agreed with each operator |
| f | Biometric capture devices | In: enrolments, verifications, clockings (`/api/v1/biometrics/*`, `/api/v1/attendance/clockings`) | **Working** with the device simulator; device certification with the hardware partner |
| g | Syria Budget Transparency Portal | Out: budget execution by ministry and economic chapter (`GET /api/v1/transparency/budget-execution`, scope `transparency.read`) | **Working** (sample data); publication rules and schedule to be agreed with the Portal |
| h | Others named by the Employer | — | To be listed |

All adapters, API definitions and integration code built under the contract are custom software
whose source code and rights vest in the Government (2.17.5).

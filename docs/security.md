# ZenithCore FMIS – Security controls

## In the product (this repository)

| Area | Control | Where |
|---|---|---|
| Authentication | scrypt password hashes; signed tokens (HS256) with expiry | `lib/security.ts` |
| | **Two-step sign-in** with any authenticator app (TOTP, RFC 6238, ±30 s): the password alone gives only a 5-minute second-step token; each code is accepted once (replay refused); 10 one-time recovery codes, stored as hashes; secrets encrypted with AES-256-GCM under `TOTP_KEY` | `lib/totp.ts`, `modules/security` |
| | The `SECURITY` rule (effective-dated, audited) sets the roles that **must** use two-step sign-in; until they set it up, those users can reach only the set-up screen. Production pack: administrators, treasury, controllers, accountants, budget directorate | `rules.service.ts`, `server.ts`, `packs/` |
| | Password policy from the same rule: minimum length (8–64; production 12), letters and digits, not the user name, not one of the last *n* passwords (history), maximum age with a forced change | `modules/security` |
| | Changing the password, turning on two-step sign-in, an administrator's reset or *Sign out everywhere* ends every other session at once | `server.ts` (`sessions_valid_after`) |
| | Lock-out after 5 failed sign-ins or second-step codes for 15 minutes (`LOGIN_MAX_FAILED`, `LOGIN_LOCK_MINUTES`); every attempt audited | `modules/users`, `modules/security` |
| | **Access review**: every account with role, organisation, two-step status, last sign-in, password age and flags (two-step missing, locked, dormant 90 days, password expired, few recovery codes); CSV for the periodic review; administrators reset two-step sign-in with a recorded reason | `modules/security`, web *Security* |
| | New and reset accounts get a one-time temporary password that must be changed at first sign-in | `modules/users`, web *Change password* |
| | A deactivated account, or a changed role or organisation, ends existing sessions at the next request | `server.ts` |
| Authorisation | Role and organisation checked on every request and every query (row-level scoping by ministry, controller, governorate) | `budget.service.ts` `scopeFilter` |
| | Segregation of duties: one person decides at most one step of a request, also under delegation; payroll prepared and approved by different people | `documents.service.ts`, `payroll.service.ts` |
| | Delegation is time-boxed, reasoned, revocable and recorded on every decision | `modules/delegation` |
| Integrity | Hash-chained, append-only audit trail with an integrity check | `modules/audit` |
| | Optimistic locking against double approval; database locks around budget reservation | `documents.service.ts` |
| | Payments: one end-to-end ID per order, status query before any resend | `modules/payments` |
| Partner APIs | API keys stored as SHA-256 hashes; scopes; per-client rate limit; idempotency keys | `modules/integration` |
| Public portal | No personal data published; receipt check needs the receipt's code (HMAC); access codes for helpdesk questions; rate limits and a honeypot against automated submissions | `modules/helpdesk`, `modules/receipts` |
| Web | Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`; HSTS with `HSTS=1` | `server.ts` |
| | CSV exports neutralise spreadsheet formulas | `reports.service.ts` |
| Configuration | The API **refuses to start in production** with `DEMO_MODE=1`, a missing or short `JWT_SECRET`, `SIGNING_SECRET` or `TOTP_KEY`, or missing `MOAD_API_KEY` / `RECEIPT_SECRET` | `lib/config.ts` |
| Assurance | Every build: `npm audit` (no critical vulnerabilities in shipped packages), the security tests (unauthenticated calls, forged tokens, replayed codes, injection-style input never causing a server error, headers), and a passive OWASP ZAP baseline scan of the running system with its report kept | `.github/workflows/ci.yml`, `test/security.test.ts` |
| Monitoring | `/api/metrics` needs `METRICS_TOKEN` in production | `routes.ts` |

## Production checklist

- [ ] `NODE_ENV=production`; `DEMO_MODE` unset
- [ ] `JWT_SECRET`, `SIGNING_SECRET`, `TOTP_KEY` (each ≥ 32 random characters), `RECEIPT_SECRET`, `MOAD_API_KEY`, `METRICS_TOKEN` from the secrets store; rotated at least yearly (rotating `TOTP_KEY` means users set up two-step sign-in again)
- [ ] `SECURITY` rule reviewed with the Ministry: roles that must use two-step sign-in, password length, history and age
- [ ] Access review exported and signed off quarterly
- [ ] Seed only reference data; no demonstration users or passwords
- [ ] TLS terminated at the load balancer, `HSTS=1`, `TRUST_PROXY=1`
- [ ] Database reachable only from the application network; least-privilege database user
- [ ] Backups encrypted (`BACKUP_GPG_RECIPIENT`) and copied to the DR site
- [ ] Independent penetration test before go-live, and after each major release
- [ ] Mutual TLS or a VPN on the CBS link, as CBS requires

## Not yet in the product

Single sign-on (SAML/OpenID Connect with the government directory), hardware keys (FIDO2/WebAuthn), field-level encryption of personal data at rest, and a security information and event management (SIEM) feed are planned for the implementation phase.

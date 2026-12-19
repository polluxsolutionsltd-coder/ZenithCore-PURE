# ZenithCore – administrator guide

This guide is for the people who install, configure and run ZenithCore: system administrators and the Ministry's IT team. Users have the [user guide](user-guide.en.md), also in [Arabic](user-guide.ar.md) and [French](user-guide.fr.md), and the same text is on the *Help* screen. Developers have the [API guide](../api/README.md).

Related documents:

| Topic | Document |
|---|---|
| Security controls and production checklist | [security.md](../security.md) |
| High availability, backups and disaster recovery | [ha-dr-runbook.md](../ha-dr-runbook.md) |
| Performance and capacity | [performance.md](../performance.md) |
| Legacy data migration | [data-migration.md](../data-migration.md) |
| Accessibility | [accessibility.md](../accessibility.md) |

## 1. What runs where

| Component | What it is |
|---|---|
| **API and web application** | One Node.js 22 service (`npm start`, port 8080) that serves the screens and the API. It is stateless, so several copies can run behind a load balancer. |
| **Database** | PostgreSQL 16. All data, the audit trail, the electronic-signature keys (encrypted) and the business rules live here. |
| **Central Bank link** | Payment orders go to the URL in `CBS_URL`. For tests and the demonstration this is the **CBS sandbox** (`npm run start:cbs`, port 8090), a simulation that is not a bank. In production it points to the Central Bank's interface, over the VPN or mutual TLS the bank requires. |
| **Reverse proxy** | Terminates TLS (Caddy, nginx or the government load balancer). Set `TRUST_PROXY=1` so that client addresses are read from it. |

The API applies database migrations itself at start-up. They are forward-only and recorded, so the same version can start on an empty or an existing database.

## 2. Installing

### Demonstration or training (Docker)

```bash
docker compose up --build -d                  # database, API with the web app, CBS sandbox
docker compose exec api npm run db:seed       # demonstration data – WIPES the database
```

The demonstration accounts use the password set by `SEED_PASSWORD` (default `Demo@2027`).

`deploy/review/` installs the same stack on a single server behind Caddy, for an online review, with automatic HTTPS when a domain is given (`install.sh`). Everything is behind one shared review password, asked once and then remembered by a cookie, so it does not interfere with ZenithCore's own sign-in. Use `update.sh` to deploy the latest code, and `set-password.sh` to change the review password (all browsers then have to enter the new one). People outside the team (an expert, a partner, an evaluator) get their own review login with `reviewer.sh add <name>`, and lose it with `reviewer.sh remove <name>`. Other platforms on the same server keep their own address behind this Caddy with `app-site.sh <address> <container:port>` (for example `app-site.sh erp.example.co.ke zenithcore-web:80`, the container being on the `zenithcore_default` Docker network); they get their own certificate and no review password. `app-site.sh --remove <address>` takes one away.

### Production

1. Provision PostgreSQL 16:
   - Use a dedicated database and a least-privilege user.
   - Make it reachable only from the application network.
   - Set up streaming replication to a standby, and WAL archiving to the backup store (see the HA/DR runbook).
2. Build the image (`docker build -t zenithcore .`) or install Node.js 22 and run `npm ci && npm run build:web`.
3. Set the environment (section 3) from the government's secrets store, never in a file in the repository.
4. Load the reference data once, on the empty database, **without** demonstration data:

   ```bash
   NODE_ENV=production SEED_DEMO=0 SEED_PASSWORD='<temporary admin password>' npm run db:seed
   ```

   This loads the country pack's reference data and rules, plus one `admin` account. Sign in as `admin`, change the password, and set up two-step sign-in straight away. **Never run `db:seed` again on a live database: it recreates the schema.**
5. Start the API (`NODE_ENV=production npm start`) behind the proxy. Check that `/api/health/deep` answers `ready: true` with status `ok` (section 7).

With `NODE_ENV=production`, the API **refuses to start** if a setting is unsafe:
- demonstration mode is on
- a secret is missing or shorter than 32 characters

The reasons are printed at start-up.

## 3. Settings (environment)

### Required in production

| Setting | Purpose |
|---|---|
| `NODE_ENV=production` | Turns on the start-up safety checks |
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Signs session tokens. At least 32 random characters. |
| `SIGNING_SECRET` | Protects the users' electronic-signature keys. At least 32 characters. **Losing it makes existing signatures unverifiable; back it up with the database keys.** |
| `TOTP_KEY` | Encrypts the two-step sign-in keys. At least 32 characters. Changing it means every user sets up two-step sign-in again. |
| `RECEIPT_SECRET` | Signs the verification codes on receipts and printed forms |
| `MOAD_API_KEY` | API key of the civil service (MoAD) personnel interface. The demonstration key is public and must never be used. |
| `METRICS_TOKEN` | Bearer token for `/api/metrics`. Without it, metrics are refused in production. |
| `CBS_URL` | Central Bank payment interface |

### Optional

| Setting | Default | Purpose |
|---|---|---|
| `PORT` | 8080 | Listening port |
| `DB_DRIVER` | built-in client | `pg` uses node-postgres instead; both are tested |
| `DB_POOL_MAX` | 10 | Database connections per API instance |
| `DB_START_ATTEMPTS` | 30 | How many times start-up waits for the database |
| `COUNTRY_PACK` | `sy` | Country pack (`sy` Syria, `template` for another country) |
| `JWT_TTL_SECONDS` | 28800 (8 h) | Session length |
| `LOGIN_MAX_FAILED` / `LOGIN_LOCK_MINUTES` | 5 / 15 | Lockout after failed sign-ins |
| `TOTP_ISSUER` | ZenithCore FMIS | Name shown in authenticator apps |
| `CBS_TIMEOUT_MS` / `CBS_MAX_ATTEMPTS` / `CBS_BACKOFF_MS` | 5000 / 3 / 1000 | Calls to the Central Bank link |
| `MOAD_RATE_PER_MINUTE` | 120 | Rate limit of the MoAD interface |
| `PUBLIC_SUBMISSIONS_PER_HOUR` | 10 | Help-desk submissions per address on the public portal |
| `PUBLIC_URL` | from the request | Address printed in the verification links on forms |
| `TZ_DISPLAY` | Asia/Damascus | Time zone of printed dates |
| `TRUST_PROXY` | off | `1` behind a reverse proxy |
| `HSTS` | off | `1` to send Strict-Transport-Security (HTTPS only) |
| `LOG_REQUESTS` | off | `1` writes one structured log line per request, with its correlation id |
| `DEMO_MODE` | off | `1` only for demonstrations: shows the demonstration accounts and the sandbox link. **Refused in production.** |
| `SEED_DEMO` / `SEED_PASSWORD` | demo on / `Demo@2027` | Used by `db:seed` only |

## 4. Users, roles and organisations

- **Creating accounts.** Under *Users*, create each account with its role and organisation (ministry, spending unit, treasury office). The user changes the temporary password at first sign-in.
  - The roles are listed in the user guide.
  - An organisation's scope limits what its users see. For example, a spending unit sees only its own requests, and a ministry approver only their ministry's.
- **Changes take effect at once.** Changing a role or organisation, or deactivating an account, ends that user's sessions immediately. Deactivate rather than delete, so the audit trail keeps its names.
- **Segregation of duties** is enforced by the system:
  - Nobody approves their own payment request, voucher or variation.
  - An award is proposed by the procurement officer and approved by the ministry.
  - A commitment's visa is given by the Financial Controller.
- **Delegations** (*Delegations*): approvers delegate for a period, and the administrator can set one up for a user who is unexpectedly absent. Every delegated decision is recorded as taken on behalf of the absent user.
- **Access review** (*Security*): accounts, roles, last sign-in, dormant accounts and two-step status. Export it and have it signed off every quarter.
- **Resetting two-step sign-in.** If a user loses their phone, reset their two-step sign-in under *Security*, with a reason; the action is audited. The user then sets it up again at the next sign-in.

## 5. Business rules

Thresholds and limits are **rules with an effective date** (*Rules*). A new value applies from its date, and earlier values still apply to earlier transactions. Every value is validated before it is accepted, and every change is audited.

| Rule | What it sets |
|---|---|
| `VISA_THRESHOLD` | Payment requests above it need the Financial Controller's visa |
| `PROCUREMENT_METHOD` | Methods by estimate band, and minimum bid days |
| `CASH_LIMIT_MONTHLY` | Monthly cash limits by ministry |
| `WORKFLOW_ROUTE`, `VIREMENT_LIMITS` | The approval route of payment requests, and who decides which virements |
| `CONTRACT_MANAGEMENT` | Variation limit, maximum advance, retention and guarantee percentages, guarantee warning days |
| `SECURITY` | Password length, history and age; roles that must use two-step sign-in |
| `REJECTION_REASON_MIN` | Minimum length of a reason |
| Others | Shown with their description on the *Rules* screen |

The values in the Syria pack are **samples, to be confirmed with the Ministry**. The country pack (`apps/api/src/packs/`) holds:
- the chart of accounts and budget classification
- the organisations
- the initial rules
- the GFS bridge
- the printed-form texts

The `template` pack is the starting point for another country.

## 6. Data migration

Load legacy data under *Data migration*, in the order the screen shows (organisations, suppliers, budget lines, employees…), from the templates it provides:
- **Dry run first.** It reports every row with a problem and saves nothing.
- **Roll back if needed.** A real load is recorded as a batch and can be rolled back as one.

Procedures and reconciliation checks are in [data-migration.md](../data-migration.md).

## 7. Monitoring

| Endpoint | Use |
|---|---|
| `/api/health` | Liveness: the process answers. Used by the container health check. |
| `/api/health/deep` | Readiness and status: `ready` is false (HTTP 503) only when the database cannot be reached, so the load balancer stops sending traffic. `status` is `degraded` when the Central Bank link does not answer or interface messages have failed for good, and the response shows the schema version. |
| `/api/metrics` | Prometheus metrics: requests and latency by route, payment requests by status, interface messages by status, database pool and availability. Needs `Authorization: Bearer $METRICS_TOKEN`. |

- **Logs:** structured JSON lines with a correlation id. When a user sees an unexpected error, the message shows a reference: it is the correlation id, which finds the request in the logs.
- **Interfaces:** the *Integration* screen shows each interface's messages, failures and retries.

Alert on:
- readiness failures
- error rate
- p95 latency above 1 second
- payments returned by the bank
- failed interface messages
- backups not taken

## 8. Backups and recovery

| Command | What it does |
|---|---|
| `scripts/backup.sh` | `pg_dump` archive with a SHA-256 checksum and a readability check. Optional GPG encryption (`BACKUP_GPG_RECIPIENT`) and retention (`BACKUP_KEEP_DAYS`). |
| `scripts/restore.sh <file> <target-url>` | Checks the checksum, refuses to overwrite a database with data unless `--force`, restores, then runs `scripts/verify-db.ts`: schema version, counts, ledger balance, audit-chain integrity. |

Back up the **secrets** too (`SIGNING_SECRET`, `TOTP_KEY`, `RECEIPT_SECRET`, `JWT_SECRET`), separately from the database: a restored database cannot verify signatures without `SIGNING_SECRET`.

Recovery objectives, replication, failover to the DR site and drills are in the [HA/DR runbook](../ha-dr-runbook.md). The test suite restores a backup into an empty database on every change.

## 9. Upgrading

1. Read the release notes.
2. Take a backup and check it (`scripts/backup.sh`, then `scripts/restore.sh` into a scratch database).
3. Deploy the new version. Migrations run at start-up; with several instances, start one first and wait for `/api/health/deep`, then the others.
4. Check `/api/health/deep`, sign in, and verify the audit chain (*Audit trail* → verify).

Migrations are forward-only. To go back, restore the backup taken in step 2.

## 10. Security operations

| When | What |
|---|---|
| Every quarter | Access review signed off; dormant accounts deactivated |
| Every year | Secrets rotated. Rotating `TOTP_KEY` means users set up two-step sign-in again. Rotating `SIGNING_SECRET` needs a key re-wrap, planned with the vendor. |
| After each major release | Independent penetration test |
| Every month | Audit chain and signatures verified (*Audit trail*, or `GET /api/audit/verify` and `/api/signatures/verify`); the result kept |
| Every build | Dependency audit and a baseline scan in the pipeline; findings reviewed |

The full checklist, and what is not yet in the product (single sign-on, hardware keys, SIEM feed), are in [security.md](../security.md).

## 11. Troubleshooting

| Symptom | Check |
|---|---|
| The API does not start in production | The start-up message lists the unsafe settings. Set the missing secrets and remove `DEMO_MODE`. |
| `/api/health/deep` answers 503 or *degraded* | 503: the database cannot be reached. *Degraded*: the Central Bank link, or failed interface messages under *Integration*. |
| Users signed out unexpectedly | Role or organisation changed, account deactivated, two-step reset, or *sign out everywhere* used: all end sessions by design |
| A user is locked out | Wait `LOGIN_LOCK_MINUTES`, or check the access review for repeated failures |
| Payments stay *sent* | The Central Bank link (`CBS_TIMEOUT_MS`, attempts), then *Payments* → fetch returns |
| An interface message failed | *Integration*: read the error, correct at the source, retry. The idempotency key prevents duplicates. |
| A printed code does not verify | The form was printed before a change to its record (the code covers the record's facts), or `RECEIPT_SECRET` changed |

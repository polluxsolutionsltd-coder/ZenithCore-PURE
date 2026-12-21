# ZenithCore FMIS – Performance at national scale

**Status:** measured on 14 December 2026 on a small test machine, using synthetic data. The figures show how the software behaves. They do not show how production hardware will perform; that still has to be measured (see *Limits*).

## What was tested

**Data** (`scripts/load/generate.ts`, `SCALE=1`). All of it is synthetic, and the volumes are our assumptions, to be checked against the RFP and the Ministry's figures:

| | Volume |
|---|---:|
| Ministries / regional treasury offices / spending units | 28 / 14 / 1,374 |
| Budget lines | 48,027 |
| User accounts | 3,008 |
| Payment requests, year to date (about 5,000 per working day) | 1.2 million |
| Approvals / payment orders / ledger entries | 4.6 million / 1.1 million / 2.3 million |
| Hash-chained audit trail | 4.7 million entries |
| Civil servants on the payroll (Education 450,000, Health 120,000) | 1.5 million |
| Database size | 5 GB |

**Load** (`scripts/load/run.mjs`): each virtual user signs in with their own account and works with the rights of their own role. The mix is:

| Role | Share of users | What they do |
|---|---:|---|
| Spending-unit accountants | 62 % | Create and submit requests, open their own, read budget execution |
| Ministry approvers, financial controllers, regional treasury offices, Treasury HQ | 34 % | Open the inbox, open a request, approve, grant the visa or authorise it |
| Auditors and administrators | 4 % | Search the audit trail |

Every action also refreshes the user's notifications. Each user pauses for **8 seconds on average** between actions, which is much less than a real user, who reads, types and checks.

After the interactive load, the national jobs are timed one at a time: payroll runs, statewide reports, statements, and the full audit-chain check.

**Machine:** 2 vCPU, 8 GB RAM. PostgreSQL 16 ran with `shared_buffers` 1 GB. The API, the database, the Central Bank sandbox and the load generator itself all ran on this one machine.

## Results

| | Before tuning | After tuning |
|---|---:|---:|
| Virtual users | 500 | **1,000** |
| Requests per second | 8 | **261** |
| Server errors or time-outs | 45 % | **0** |
| Response time p50 / p95 / p99 | 45 s / 60 s / 60 s | **48 ms / 263 ms / 407 ms** |
| Sign-in p50 | 22.8 s | 44 ms |

At **2,000 virtual users** the machine reaches its limit: about 290 requests per second, with p95 at 4.6 s, and still no errors. Past that point, requests wait their turn instead of failing.

In the after-tuning run, the slowest interactive action was opening a request: p95 426 ms, p99 634 ms. Creating and submitting a request took p95 255 ms and 281 ms.

**Approval conflicts are intended behaviour.** When two approvers act on the same request, the second gets a "changed by someone else" answer (optimistic locking). The load test made this happen often on purpose by giving every treasury-office user the same 20 requests to pick from.

### National jobs (with 1,000 users' data in place, run one at a time)

| Job | Time |
|---|---:|
| Payroll, Ministry of Education: 450,020 employees (442,518 paid, 7,502 excluded by the registry check) | 7.4 s |
| Payroll, Ministry of Health: 120,018 employees | 1.7 s |
| Budget execution report, whole state (48,027 lines) | 0.6 s |
| Trial balance, year to date | 1.0 s |
| Cash statement (IPSAS cash basis) | 1.4 s |
| Budget versus actual statement | 2.3 s |
| Payments report, last 30 days (81,919 payments) | 1.3 s |
| Audit-chain check, every entry recomputed (4.74 million) | 31 s |

**How this compares with real use.** A virtual user here acts every 8 seconds. A real user acts every 30 to 60 seconds. So 1,000 virtual users send roughly the same number of requests as 4,000 to 7,500 real users working at the same moment, which is more than every account in the dataset. This is an estimate based on request rates, not a measurement of real users.

## What the load test found, and what was changed

The test found these problems; each was fixed:

1. **Missing indexes** (migration `013_performance.sql`). Request lists, inboxes, notifications, payment history, audit search and payroll queries each scanned a whole table. A spending unit's request list dropped from 370 ms to 0.6 ms.
2. **Budget execution report** (migration `014_budget_line_totals.sql`). The report added up every request and payment for every line on each view. One spending unit took 15 s. A ministry took minutes under load, and the whole state never finished. The database now keeps a running total per line, updated by triggers in the same transaction as each change. A test checks these totals against a full recount after submission, amendment, rejection, authorisation and payment. After the 1,000- and 2,000-user runs (about 18,000 new requests and several thousand approvals made concurrently), all 48,027 lines still matched a full recount. The whole state now takes 0.6 s.
3. **Inboxes missed work** (a correctness problem, not only a speed one). The inbox looked only at the 200 most recently changed requests the user could see. At national volume, the requests actually waiting for an approver could fall outside those 200. The same problem affected "My requests". Both are now filtered in the query itself. The checks on who may act now take two queries for the whole list, where they used to take up to 400.
4. **Release position and budget-line lists** called a function once per line. They now group the figures once per source. National users now pick a ministry instead of loading all 48,000 lines.
5. **Sign-in blocked the server.** The password check (scrypt) ran on the server's main thread, so every sign-in paused all other requests. It now runs on the worker thread pool. Sign-in p50 went from 22.8 s to 44 ms under load.
6. **Audit-chain lock.** There is one hash chain for the whole state. A transaction used to take its lock at its first audited step and keep it until commit, so writes queued behind each other. Entries are now linked into the chain just before commit, so the lock is held for milliseconds. They still commit or roll back together with the change they record.
7. **The audit-chain check loaded the whole log into memory.** With 4.7 million entries this would crash the server. It now reads the log in pages of 5,000.
8. **Payroll:**
   - The run wrote one row per employee in separate statements; it now writes blocks of 5,000.
   - The payroll screen loaded every employee (1.5 million) and every line of a run. It now shows employees still to enrol and gets the totals from a summary.
   - A run's detail shows every excluded employee and the first 500 included ones.
9. **Memory.** Under load, the API was killed at 2.7 GB by very large responses, such as every budget line in the state sent to national users. Items 4 and 8 remove those responses.

The new tests in `apps/api/test/performance.test.ts` cover items 2, 3 and 8.

## Against RFP 2.6.1 (1.5 million employees, about 2,000 simultaneous users)

| RFP 2.6.1 | Measured here |
|---|---|
| Growth to at least 1.5 million employees | 1.5 million civil servants on the payroll in the test database; the largest ministry (450,020 staff) runs its payroll in 7.4 s |
| About 2,000 users at the same moment | 2,000 virtual users with no errors (p95 4.6 s on the 2-vCPU test machine); 1,000 virtual users at p95 263 ms. Each virtual user acts every 8 s, four to seven times as often as a person |

Stage 2 (22 December 2026) added a check on every signed-in request – the account's access profile
and read-only role (RFP 2.1.7) – read in the same query that already confirms the account is active,
so no extra round trip. The CI load-smoke run checks every build for a regression.

**Not yet in the load mix:** the employee self-service portal, leave, HR cases and the new export
formats. They are covered by functional tests but have not been measured under national load. With
1.5 million potential portal users, the portal load (payslips at month end in particular) must be
added to the scripts and measured on the review server or the target hardware before go-live.

## Limits, and what remains

- **One small, shared machine.** The load generator used part of the same 2 vCPUs. Network latency between users and the data centre is not included.
- **Synthetic data.** It is more evenly spread than real data, where some units and some days of the month are much busier.
- **The audit chain is the main remaining point where writes queue.** At 1,000 users the average wait for its lock was 48 ms. If production needs more write capacity, there are two options to evaluate: a chain per period linked to the previous one, or entries appended in batches.
- **The full audit-chain check takes about 30 s per 5 million entries.** It should run nightly and on demand, not on every page.
- **Production sizing is a proposal, not a measurement:**
  - database server: 8 vCPU, 32 GB RAM, NVMe disks, with a streaming replica that can also serve reports
  - application: two servers of 4 vCPU and 8 GB behind a load balancer
  
  This should be confirmed with the same scripts on the target hardware, or on the review server, before go-live.

## How to repeat it

```bash
createdb zenithcore_load                                   # the generator refuses any database whose name lacks "load"
DATABASE_URL=postgresql://…/zenithcore_load SCALE=1 npm run load:generate   # about 5 minutes, 5 GB
psql … -c "CREATE DATABASE zenithcore_load_base TEMPLATE zenithcore_load"   # snapshot, for scripts/load/reset.sh
scripts/load/api.sh                                        # API and Central Bank sandbox on the load database
USERS=1000 DURATION=180 RAMP=90 npm run load:run -- http://localhost:8080 load-results
```

`scripts/load/reset.sh` restores the snapshot between runs. The raw results of the runs above are in `docs/load-results/2026-12-14/`. Every build runs a small version in CI: 1 % of the data and 100 users for 60 s, failing above 1 % server errors.

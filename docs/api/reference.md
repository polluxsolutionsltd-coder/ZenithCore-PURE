# ZenithCore API reference

Generated from the running code by `npm run docs:api`; do not edit. Who may call each route was found by calling it as every role on a test database.

740 operations in 37 groups. The same description is served by every server at `/api/openapi.json` and shown at `/api-docs.html`.

## Sign-in and session

Sign in (with the optional second step), your profile and two-step sign-in.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `POST` | `/api/auth/login` | Sign in; returns a token, or a second-step challenge when two-step sign-in is on | Anyone (no sign-in) |
| `POST` | `/api/auth/login/second-step` | Complete sign-in with the six-digit code (or a recovery code) | Anyone (no sign-in) |
| `POST` | `/api/auth/logout` | Sign out: ends the session on the server; after a government sign-in, returns the provider's sign-out address | Any signed-in user |
| `GET` | `/api/auth/sso/start` | Single sign-on: sends the browser to the government identity provider (OpenID Connect, PKCE) | Anyone (no sign-in) |
| `GET` | `/api/auth/sso/callback` | Single sign-on: the provider's return; checks the ID token and opens a session | Anyone (no sign-in) |
| `GET` | `/api/me` | Your profile: name, role, organisation | Any signed-in user |
| `GET` | `/api/me/security` | Your two-step sign-in status and recent sign-ins | Any signed-in user |
| `POST` | `/api/me/mfa/setup` | Start setting up two-step sign-in (returns the secret and QR code) | Any signed-in user |
| `POST` | `/api/me/mfa/enable` | Turn on two-step sign-in with a first code; returns recovery codes | Any signed-in user |
| `POST` | `/api/me/mfa/disable` | Turn off two-step sign-in (password and code required) | Any signed-in user |
| `POST` | `/api/me/mfa/recovery-codes` | Issue new recovery codes | Any signed-in user |
| `POST` | `/api/me/sign-out-everywhere` | End all your sessions on every device | Any signed-in user |
| `GET` | `/api/demo-users` | Demonstration accounts (demonstration mode only; refused otherwise) | Anyone (no sign-in) |
| `POST` | `/api/me/password` | Change your password | Any signed-in user |
| `GET` | `/api/me/contact` | Your e-mail and mobile number for notifications, and the channels you receive | Any signed-in user |
| `POST` | `/api/me/contact` | Change your notification addresses and channels | Any signed-in user |
| `GET` | `/api/me/calendar` | Whether your calendar feed is active | Any signed-in user |
| `POST` | `/api/me/calendar` | Create or replace your private iCalendar feed address (shown once) | Any signed-in user |
| `POST` | `/api/me/calendar/stop` | Stop your calendar feed | Any signed-in user |
| `GET` | `/api/me/signing-key` | Your signing key, its X.509 certificate and earlier keys | Any signed-in user |

## Security

Access review and second-step resets.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/security/sessions` | Sessions: who is signed in, from which workstation and address, and how sessions ended <br><small>query: `active`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/security/sessions/{sid}/end` | End a user's session | Administrator |
| `GET` | `/api/security/workstations` | Workstations, their failed sign-ins and whether they are disabled | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/security/workstations/{id}/unlock` | Enable a disabled workstation, with the reason | Administrator |
| `GET` | `/api/security/access-review` | Access review: accounts, roles, last sign-in, two-step status, dormant accounts <br><small>query: `format`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/users/{id}/mfa-reset` | Reset a user's two-step sign-in (reason required, audited) | Administrator |
| `GET` | `/api/security/role-matrix` | Role–permission matrix generated from the configuration, with what each role used <br><small>query: `format`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/security/threshold-matrix` | Approval threshold matrix from the rules in force on a date <br><small>query: `format`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/security/users/{id}/signing-key/retire` | Rotate or revoke a user's signing key and certificate | Administrator |
| `GET` | `/api/security/certificates` | Certificate register: signing, TLS, VPN, 802.1X and partner certificates with their expiry | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/security/certificates` | Register a certificate from its PEM | Administrator |
| `POST` | `/api/security/certificates/{id}/retire` | Mark a certificate replaced or revoked | Administrator |
| `GET` | `/api/security/masking` | Masking of personal data in this database: the runs recorded and a check of its state | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/security/access-reviews` | Signed access reviews of the backups and user accounts, and when the next is due | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/security/access-reviews` | Sign an access review | Administrator, Auditor |

## Payment requests

Payment requests (documents): creation, submission, the approval chain, signatures.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/documents` | Payment requests in your scope <br><small>query: `scope`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/documents` | Create a payment request (draft); clientRef makes a retry safe | Spending unit |
| `GET` | `/api/documents/{id}` | A payment request with checks, history, signatures and payment order | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/documents/{id}/submit` | Submit a draft for approval | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/documents/{id}/amend` | Amend a returned request | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/documents/{id}/actions/{action}` | Act on a request: approve, reject, grant_visa, refuse_visa, authorise (signed) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |

## Workflow

Notifications and delegations of authority.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/notifications` | Your notifications | Any signed-in user |
| `POST` | `/api/notifications/{id}/read` | Mark a notification as read | Any signed-in user |
| `GET` | `/api/delegations` | Delegations of authority | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/delegations` | Delegate your approvals to a colleague for a period | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/delegations/{id}/revoke` | Revoke a delegation | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |

## Budget execution

Budget lines, allotment releases, cash plan, virements.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/budget-lines` | Budget lines in your scope with allotment, commitments, payments and availability <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/releases/position` | Allotment release position by ministry and quarter <br><small>query: `ministry`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/releases/ministries` | Ministries for the release screens | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/cash-plan` | The cash plan by month <br><small>query: `year`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cash-plan` | Update the cash plan | Ministry approver |
| `GET` | `/api/apportionment` | Monthly apportionment of each line (default one twelfth a month) <br><small>query: `ministry`, `year`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/apportionment/{line}` | Set a line's twelve monthly figures (they must add up to the allotment) | Budget Directorate, Ministry approver |
| `GET` | `/api/budget-revisions` | Revisions of apportionments and supplementary budgets | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-revisions` | Prepare a redistribution between spending units within a classification (ministry), or a supplementary budget (Budget Directorate, with the law) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/budget-revisions/{id}/decision` | Approve or reject a revision (another officer of the Budget Directorate) | Budget Directorate |
| `GET` | `/api/sub-warrants/recipients` | Who the user may issue sub-warrants to: the ministry's spending units (three tiers), or the unit's agencies | Ministry approver, Spending unit |
| `GET` | `/api/sub-warrants` | Sub-warrants (ministry to unit) and sub-sub-warrants (unit to agency) (?tier=&status=) <br><small>query: `status`, `tier`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/sub-warrants` | Prepare a sub-warrant or sub-sub-warrant, an issue or a withdrawal | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/sub-warrants/prepare` | Funds requirement of the ministry's units for a month, from forecasts or apportionment, after adjustments (percent or amount by fund, programme, economic, unit) | Ministry approver |
| `POST` | `/api/sub-warrants/batch` | Issue the prepared sub-warrants: one per spending unit, for approval | Ministry approver |
| `POST` | `/api/sub-warrants/{id}/decision` | Approve (signed) or reject a sub-warrant – another person of the issuing body | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/forecasts/{line}` | A spending unit's expenditure forecast for a line, by month | Spending unit |
| `GET` | `/api/funds-register` | Funds control register: appropriation, warrants, sub-warrants, agencies, commitments, requests, payments and what is available, by line and classification (exportable) <br><small>query: `format`, `ministry`, `year`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/virements` | Virements (transfers between budget lines) | Administrator, Auditor, Budget Directorate, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/virements` | Request a virement between budget lines | Ministry approver, Spending unit |
| `POST` | `/api/virements/{id}/decision` | Approve or reject a virement (signed) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |

## Commitments

Commitments (engagements) and the Financial Controller's visa.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/requisitions` | Requisitions (purchase, travel, general expense) with their status – awaiting funds, funds committed, deleted – and, for those waiting, whether funds are there now (?status=&kind=) <br><small>query: `kind`, `status`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/requisitions` | Enter a requisition; committed at once if funds allow (a purchase requisition becomes a purchase order); a general expense requisition without funds waits | Spending unit |
| `POST` | `/api/requisitions/commit` | Commit the selected requisitions awaiting funds, each if funds are now adequate | Spending unit |
| `POST` | `/api/requisitions/{id}/delete` | Delete a requisition awaiting funds (kept as deleted, with the reason) | Spending unit |
| `POST` | `/api/purchase-orders/{id}/advance` | Raise the supplier's advance on a purchase order as a payment request on its commitment (once the commitment is active) | Spending unit |
| `GET` | `/api/commitments/{id}/deletion` | The commitment to be deleted and whether it can be: only with funds committed and no claim registered or authorised | Ministry approver, Spending unit |
| `POST` | `/api/commitments/{id}/delete` | Delete a commitment after confirmation; its funds return to the line | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/commitment-freezes` | Freezes of commitments, active and lifted | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/commitment-freezes` | Freeze new commitments on a classification (fund, economic code or its first digits, programme), optionally for one spending unit (sub-warrant) or agency (sub-sub-warrant) | Budget Directorate, Ministry approver, Treasury HQ |
| `POST` | `/api/commitment-freezes/{id}/lift` | Lift a freeze | Budget Directorate, Ministry approver, Treasury HQ |
| `GET` | `/api/commitments` | Commitments in your scope, with drawn and remaining amounts <br><small>query: `format`, `line`, `status`, `supplier`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/commitments` | Raise a direct commitment (within the direct-purchase band) | Spending unit |
| `GET` | `/api/commitments/{id}` | A commitment with what was drawn on it | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/commitments/{id}/visa` | Grant or refuse the Financial Controller's visa (signed) | Financial Controller |
| `POST` | `/api/commitments/{id}/close` | Close a commitment and release what was not drawn (not one under contract) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |

## Procurement

Suppliers and procurements: request, tender, bids, award.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/suppliers` | Supplier register with status, open commitments and performance rating | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/suppliers` | Register a supplier (IBAN checked) | Procurement officer |
| `POST` | `/api/suppliers/{id}/status` | Suspend or reinstate a supplier (reason required) | Procurement officer |
| `GET` | `/api/procurements` | Procurements in your scope | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/procurements` | Request a procurement on a budget line; the method follows the estimate | Spending unit |
| `GET` | `/api/procurements/{id}` | A procurement with its bids and history | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/procurements/{id}/open` | Open the procurement for bids with a closing date | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/procurements/{id}/bids` | Record a bid | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/procurements/{id}/propose` | Propose the award to the lowest compliant bid (or justify another) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/procurements/{id}/award` | Approve the award (signed); raises the commitment | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/procurements/{id}/cancel` | Cancel a procurement (reason required) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |

## Contracts

Contract management: register, guarantees, acceptance, payments, variations, closure.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/contracts` | Contract register: value with variations, progress, payments, alerts <br><small>query: `format`, `status`, `supplier`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/contracts` | Register a contract on an awarded commitment; milestones must add up to it | Procurement officer |
| `GET` | `/api/contracts/alerts` | Guarantees about to lapse, overdue milestones and contracts | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/contracts/registrable` | Active commitments without a contract that one can be registered on | Procurement officer |
| `GET` | `/api/contracts/{id}` | A contract: milestones, payment checks and split, guarantees, variations, signatures | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/contracts/{id}/guarantees` | Record a guarantee | Procurement officer |
| `POST` | `/api/contracts/{id}/guarantees/{gid}/release` | Release a guarantee once nothing is left for it to cover | Procurement officer |
| `POST` | `/api/contracts/{id}/milestones/{mid}/accept` | Accept a milestone (signed acceptance certificate) | Spending unit |
| `POST` | `/api/contracts/{id}/payments` | Raise a payment request from the contract: advance, milestone or retention release | Spending unit |
| `POST` | `/api/contracts/{id}/variations` | Propose a variation of amount and/or end date | Procurement officer |
| `POST` | `/api/contracts/{id}/variations/{vid}/decision` | Approve (signed) or reject a variation | Ministry approver |
| `POST` | `/api/contracts/{id}/close` | Close a completed contract and rate the supplier | Procurement officer |
| `POST` | `/api/contracts/{id}/terminate` | Terminate a contract (signed); optionally call the performance guarantee | Ministry approver |
| `POST` | `/api/contracts/{id}/cancel` | Cancel a registered contract (signed); the unpaid reservation is returned | Ministry approver |
| `POST` | `/api/contracts/{id}/reregister` | Re-register an incomplete contract in the new fiscal year | Procurement officer |

## Payments and bank

Payment orders to the Central Bank, returns, bank accounts, reconciliation.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/payment-orders` | Payment orders and their status at the Central Bank <br><small>query: `status`</small> | Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payment-orders/{id}` | A payment order with its messages | Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payment-orders/{id}/send` | Send a payment order to the Central Bank | Administrator, Treasury HQ |
| `POST` | `/api/payment-orders/{id}/reissue` | Reissue a returned payment | Administrator, Treasury HQ |
| `POST` | `/api/payments/poll-returns` | Fetch returned payments from the Central Bank | Administrator, Treasury HQ |
| `GET` | `/api/bank-accounts` | Treasury bank accounts | Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/reconciliation/import` | Import a bank statement | Administrator, Treasury HQ |
| `GET` | `/api/reconciliation` | Reconciliation: matched and unmatched lines <br><small>query: `accountId`, `period`</small> | Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/reconciliation/lines/{id}/explain` | Explain an unmatched line | Administrator, Treasury HQ |
| `POST` | `/api/reconciliation/complete` | Complete the reconciliation | Administrator, Treasury HQ |

## Revenue

Revenue management: codes, receipts, plans, collectors, bank payment orders, collector statements, sharing, refunds, taxpayers and reports.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/revenue/classification` | Revenue codes with kind, budget, sharing and current governorate share | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/classification` | Create or change a revenue code | Administrator, Treasury HQ |
| `GET` | `/api/revenue/governorates` | Governorates and whether they receive shares | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/governorates` | Create or change a governorate | Administrator, Treasury HQ |
| `GET` | `/api/revenue/tax-offices` | Tax offices | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/collectors` | Collectors of public monies | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/collectors` | Appoint or change a collector | Administrator, Revenue officer (cashier), Treasury HQ |
| `POST` | `/api/revenue/collectors/{no}/remove` | Remove a collector (deleted if never used, otherwise ended) | Administrator, Revenue officer (cashier), Treasury HQ |
| `GET` | `/api/revenue/banks` | Revenue-collecting banks | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/banks` | Create or change a revenue-collecting bank | Administrator, Treasury HQ |
| `POST` | `/api/revenue/banks/{code}/delete` | Delete a bank no record refers to | Administrator, Treasury HQ |
| `GET` | `/api/revenue/control-accounts` | Revenue control accounts: opening, entries and balance (?year=) <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/plans` | Current revenue plans of a year (?year=) <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/plans` | Set or revise a plan (annual, monthly spread or given months) | Budget Directorate, Treasury HQ |
| `POST` | `/api/revenue/plans/import` | Import plans from a file (revenue_code,governorate,annual[,12 months]) | Budget Directorate, Treasury HQ |
| `GET` | `/api/revenue/plans/history` | Every version of a plan (?year=&code=&governorate=) <br><small>query: `code`, `governorate`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/taxpayers` | Taxpayers (?q= name or TIN) <br><small>query: `q`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/taxpayers` | Register a taxpayer and issue the TIN | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/taxpayers/{tin}` | A taxpayer's account: assessed, paid, arrears | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/taxpayers/{tin}/assessments` | Record a tax assessment | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/files` | Payment-order files from the banks | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/files` | Import a bank's payment-order file (CSV with control totals) | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/files/{id}/orders` | The payment orders of a file | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/files/{id}/post` | Post a file (once): Cash Control, Shared Revenue – Receipts, Incorrect Receipts | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/statements` | Collector statements | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/statements` | Enter a collector statement | Administrator, Revenue officer (cashier) |
| `POST` | `/api/revenue/statements/{id}/banked` | Confirm the bank deposit of a statement | Administrator, Revenue officer (cashier) |
| `POST` | `/api/revenue/fx-advices` | Record foreign-currency revenue advised by the Central Bank | Revenue officer (cashier), Treasury HQ |
| `GET` | `/api/revenue/pending` | Collections waiting: unclassified, manual codes, not yet shared | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/sharing` | Run the sharing of everything collected up to a date | Revenue officer (cashier), Treasury HQ |
| `POST` | `/api/revenue/sharing/manual` | Share manual-code collections by hand (Treasury HQ) | Treasury HQ |
| `POST` | `/api/revenue/reclassify` | Move a collection to the right revenue code | Administrator, Revenue officer (cashier) |
| `POST` | `/api/revenue/office-transfer` | Move a collection to another tax office (analysis only) | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/refunds` | Revenue refunds | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/refunds` | Request a refund | Administrator, Revenue officer (cashier) |
| `POST` | `/api/revenue/refunds/{id}/decision` | Approve or reject a refund (Treasury HQ, not the requester) | Treasury HQ |
| `GET` | `/api/revenue/year-end/{year}` | What still keeps the revenue year open | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/years` | Revenue years with their status, what the rollover carried and the control-account balances | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/years` | Opens the next revenue year (rollover): accounts created with balances carried forward; the previous year stays open | Administrator |
| `POST` | `/api/revenue/years/{year}/close` | Closes a revenue year after the completeness check; its book becomes read only | Administrator |
| `GET` | `/api/revenue/districts` | Districts, with their governorate, seat and tax offices <br><small>query: `governorate`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/districts` | Adds or changes a district | Administrator, Treasury HQ |
| `POST` | `/api/revenue/tax-offices/{code}/district` | Places a tax office in a district of its governorate | Administrator, Treasury HQ |
| `GET` | `/api/revenue/fee-services` | Services with an administrative fee and the document they give | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/fee-services` | Adds or changes a fee service (non-tax revenue code) | Administrator, Treasury HQ |
| `GET` | `/api/revenue/fee-documents` | Certificates and licences issued <br><small>query: `q`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/revenue/fee-documents` | Issues the certificate or licence for a paid receipt, and sends it by email or SMS if asked | Revenue officer (cashier) |
| `POST` | `/api/revenue/fee-documents/{id}/send` | Sends a certificate or licence again by email or SMS | Revenue officer (cashier) |
| `POST` | `/api/revenue/fee-documents/{id}/revoke` | Revokes a certificate or licence issued in error | Administrator, Revenue officer (cashier) |
| `GET` | `/api/revenue/fee-documents/{id}/print` | Prints a certificate or licence (PDF with verification code) <br><small>query: `lang`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/reports` | The revenue reports available | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/revenue/reports/{key}` | A revenue report (?date=, month=, year=, from=, to=; CSV with ?format=csv) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/v1/revenue/payment-orders` | Payment system: send a bank's payment orders (API key, Idempotency-Key) | Anyone (no sign-in) |
| `GET` | `/api/revenue-codes` | Revenue codes | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/receipts/sharing` | How receipts are shared between central and local government | Administrator, Auditor, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/receipts` | Receipts issued | Administrator, Auditor, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/receipts` | Issue a receipt (with a verifiable code) | Revenue officer (cashier) |
| `POST` | `/api/receipts/{id}/cancel` | Cancel a receipt (reason required) | Administrator, Revenue officer (cashier) |

## General ledger

Chart of accounts, vouchers, periods, warrants.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/ledger/accounts` | Chart of accounts | Accountant (general ledger), Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/ledger/accounts` | Add an account to the chart | Accountant (general ledger), Administrator |
| `GET` | `/api/ledger/accounts/{code}/entries` | Entries on an account, with running balance <br><small>query: `from`, `to`</small> | Accountant (general ledger), Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/ledger/trial-balance` | Trial balance for a period <br><small>query: `format`, `from`, `level`, `to`</small> | Accountant (general ledger), Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/ledger/accounts/{code}` | Change an account's names, status or the year it is retired from (authorised levels only) | Accountant (general ledger), Administrator |
| `POST` | `/api/ledger/accounts/{code}/delete` | Delete an account nothing has been posted to and no source record implies | Accountant (general ledger), Administrator |
| `GET` | `/api/ledger/periods` | Accounting periods and their status | Accountant (general ledger), Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/ledger/periods/{period}/close` | Close an accounting period | Treasury HQ |
| `GET` | `/api/ledger/vouchers` | Manual journal vouchers | Accountant (general ledger), Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/ledger/vouchers` | Draft a manual journal voucher (balanced lines) | Accountant (general ledger) |
| `POST` | `/api/ledger/vouchers/{id}/decision` | Approve (post) or reject a voucher; never by its author | Treasury HQ |
| `POST` | `/api/ledger/vouchers/{id}/reverse` | Reverse a posted voucher | Accountant (general ledger) |
| `GET` | `/api/warrants` | Treasury warrants releasing allotments, and withdrawals (negative warrants) | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/warrants` | Prepare a Treasury warrant (issue) or a withdrawal (kind WITHDRAWAL, within what is unspent) | Budget Directorate |
| `POST` | `/api/warrants/{id}/decision` | Approve or reject a warrant | Treasury HQ |

## Financial statements

Cash statement, budget comparison, notes, year-end.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/statements/years` | Years with statements | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/statements/cash` | IPSAS cash-basis statement of receipts and payments <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/statements/budget` | Comparison of budget and actual amounts <br><small>query: `format`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/statements/notes` | Notes to the statements <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/year-end/{year}` | Year-end checklist | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/year-end/{year}/close` | Close the financial year | Treasury HQ |

## GFS reporting

GFSM 2014 and COFOG reports and the classification bridge.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/gfs/codes` | GFSM 2014 economic codes and COFOG functions (Arabic, English, French) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/gfs/bridge` | The bridge from national codes to GFS and COFOG | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/gfs/map` | Change a mapping from a date (reason required, audited) | Administrator, Budget Directorate |
| `GET` | `/api/gfs/statement` | Statement of sources and uses of cash (GFSM 2014) <br><small>query: `format`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/gfs/economic` | Revenue, expense and investment by GFS economic code <br><small>query: `format`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/gfs/functional` | Outlays by COFOG division and group <br><small>query: `format`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/gfs/matrix` | Function × economic type, budget or actual <br><small>query: `measure`, `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Budget preparation

Budget calls, the three-year framework, ministry submissions, enactment.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/bc-codes` | Register of budget classification codes by segment (fund, economic, functional, programme), with how many budget lines use each (?segment=ECONOMIC) <br><small>query: `segment`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/bc-codes` | Add a classification code with its descriptions in three languages | Administrator, Budget Directorate |
| `GET` | `/api/bc-codes/{segment}/{code}/usage` | Where a code is used: budget lines, warrants, sub-warrants, commitments, payments, requests, versions, estimates, child codes | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/bc-codes/{segment}/{code}` | Change a code's descriptions, or deactivate or reactivate it (old and new text kept in the audit trail) | Administrator, Budget Directorate |
| `POST` | `/api/bc-codes/{segment}/{code}/delete` | Delete a code nothing refers to; refused with the places it is used otherwise | Administrator, Budget Directorate |
| `GET` | `/api/plan/elements` | Planning dimensions: NDP pillars, MTSS themes, programmes, projects, components, activities, with their KPIs (targets and actuals for ?year) <br><small>query: `year`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/plan/elements` | Add a planning element under its parent (pillar > theme > programme > project > component > activity) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/plan/elements/{id}` | Change a planning element (names, objectives, years, active) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/plan/kpis` | Add or change a key performance indicator of a planning element | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/plan/kpis/{id}/values` | Set a KPI's target and/or actual for a year | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/plan/missions/{org}` | Mission statement of a ministry or agency for a year (Budget Book) | Administrator, Budget Directorate |
| `GET` | `/api/budget-calls/{id}/multi-year` | The three-year budget by planning dimension (activity up to pillar), from the requests or a version (?version) <br><small>query: `version`</small> | Administrator, Auditor, Budget Directorate, DEV_PARTNER, Financial Controller, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/budget-calls/{id}/versions` | Budget versions (scenarios) of a call: draft, executive, negotiated, parliamentary, final… | Administrator, Auditor, Budget Directorate, DEV_PARTNER, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-calls/{id}/versions` | Create a version from the requests (as approved) or as a copy of another version | Budget Directorate |
| `GET` | `/api/budget-versions/compare` | Line-by-line comparison of two versions (?a=&b=) <br><small>query: `a`, `b`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/budget-versions/{id}` | A version's lines, totals by ministry and history of changes | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-versions/{id}/lines` | Change amounts of an open version, each with a reason | Budget Directorate |
| `POST` | `/api/budget-versions/{id}/freeze` | Freeze a version for good (a parliamentary or final version needs the law reference) | Budget Directorate |
| `GET` | `/api/budget-calls` | Budget calls with each ministry's submission | Administrator, Auditor, Budget Directorate, DEV_PARTNER, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-calls` | Issue a budget call, one-year or three-year | Budget Directorate |
| `GET` | `/api/budget-calls/ministries` | Ministries for the call form | Budget Directorate |
| `GET` | `/api/budget-calls/units` | Spending units for submission lines | Ministry approver |
| `POST` | `/api/budget-calls/{id}/enact` | Enact the budget: lines appropriated, outer years kept as forward estimates (signed); with versionId, from a frozen parliamentary or final version | Budget Directorate |
| `POST` | `/api/budget-calls/{id}/framework` | Set the three-year fiscal framework | Budget Directorate |
| `POST` | `/api/budget-calls/{id}/framework/approve` | Approve the framework with a reference (signed) | Budget Directorate |
| `GET` | `/api/budget-calls/{id}/mtef` | Three-year report by ministry, GFS economic type and COFOG function | Administrator, Auditor, Budget Directorate, DEV_PARTNER, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-submissions/{id}/prefill` | Start a submission from last round's forward estimates | Ministry approver |
| `GET` | `/api/budget-submissions/{id}` | A ministry's submission with ceilings and headroom | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/budget-submissions/{id}/lines` | Save the submission's lines | Ministry approver |
| `POST` | `/api/budget-submissions/{id}/submit` | Submit to the Ministry of Finance | Ministry approver |
| `POST` | `/api/budget-submissions/{id}/decision` | Approve (with changes and reasons, signed) or return a submission | Budget Directorate |

## Assets and stores

Fixed assets, depreciation, stock items and movements.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/assets` | Fixed asset register <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/assets/classes` | Asset classes and depreciation methods | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/assets/candidates` | Paid capital spending not yet capitalised | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/assets/capitalise` | Capitalise a paid capital purchase as an asset | Stores officer |
| `POST` | `/api/assets/legacy` | Add an asset from the legacy register | Stores officer |
| `POST` | `/api/assets/{id}/dispose` | Propose an asset disposal | Stores officer |
| `GET` | `/api/assets/templates` | Asset templates | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/assets/templates` | Create or change an asset template | Accountant (general ledger), Administrator, Stores officer |
| `GET` | `/api/assets/ministries` | Ministries an asset can be transferred to | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/assets/transactions` | Asset transactions: requests waiting for a decision and the history <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/assets/transactions/{id}/decision` | Approve (signed) or reject an asset transaction | Ministry approver |
| `GET` | `/api/assets/reports/{report}` | Asset reports: code listing, register details, by organisation, custodian, type, location (map), age, vendor, value, condition; revaluations; movements; insurance <br><small>query: `format`, `from`, `to`</small> | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/assets/{id}` | One asset: its full record, history of transactions, depreciation and parts | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/assets/{id}/details` | Change an asset's descriptive details (location, custodian, condition, model, serial, insurance, order and invoice) | Stores officer |
| `POST` | `/api/assets/{id}/transactions` | Request a transaction: disposal of part, retirement, reinstatement, transfer, merge, revaluation, reclassification, depreciation adjustment, reversal | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/assets/{id}/disposal-decision` | Approve or reject a disposal | Ministry approver |
| `GET` | `/api/depreciation` | Depreciation runs | Accountant (general ledger), Administrator, Auditor, Ministry approver, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/depreciation/{period}/run` | Run depreciation for a period | Accountant (general ledger) |
| `GET` | `/api/stock/items` | Stock items and balances | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/items` | Add a stock item | Stores officer |
| `GET` | `/api/stock/units` | Stores (units holding stock) | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/stock/items/{id}/moves` | Movements of a stock item | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/receipts` | Receive stock against a purchase order line (creates and submits a receipt document) | Stores officer |
| `POST` | `/api/stock/issues` | Issue stock (creates and submits an issue voucher) | Stores officer |
| `POST` | `/api/stock/adjustments` | Adjust stock after a count (creates and submits an adjustment; reason required) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/stock/stores` | Stores of the ministry | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/stores` | Add or change a store | Administrator, Stores officer |
| `GET` | `/api/stock/duties` | Who holds each store duty (reviewer, approver, head of administration…) | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/duties` | Assign or remove a store duty | Administrator |
| `GET` | `/api/stock/workflow` | Steps of each store document kind (rule STORES_WORKFLOW) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/stock/purchase-orders` | Approved purchase orders with what is ordered, received and remaining per line | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/stock/docs` | Store documents: receipts, requests, issues, transfers, adjustments <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/docs` | Create a store document (optionally submit it) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/stock/docs/{id}` | A store document with its lines, signed steps and workflow | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/stock/docs/{id}` | Change a draft store document | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/stock/docs/{id}/submit` | Submit a store document into its workflow | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/stock/docs/{id}/act` | Review, approve or finalise a store document, or return or reject it (signed) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/stock/docs/{id}/cancel` | Cancel a draft store document | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/stock/reports/{report}` | Stores reports: balance, transactions, valuation, reorder, slow moving, consumption, receipts, pending <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Human resources

Grades, positions, employees, personnel actions, leave.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/hr/grades` | Grades and salary scales | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/positions` | Positions (establishment) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/positions` | Create a position | HR officer |
| `GET` | `/api/hr/employees` | Employees | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/employees/{no}` | An employee's record | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/actions` | Personnel actions (appointments, promotions, transfers, exits) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/actions` | Propose a personnel action | HR officer |
| `POST` | `/api/hr/actions/{id}/decision` | Approve or reject a personnel action | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/hr/cases` | Separations and movements: HR cases with their steps, deadlines and rights (?status=&employeeNo=) <br><small>query: `employeeNo`, `status`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/cases` | Open an HR case: separation, cancellation, correction, lay-off, availability, secondment, assignment | HR officer |
| `GET` | `/api/hr/cases/{id}` | An HR case with its steps | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/cases/{id}/step` | Move an HR case on: review (MoF HR), approve and sign (the ministry), reject, withdraw | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/hr/retirements` | Staff reaching the retirement age in the coming months (?months=12&ministry=&unit=) <br><small>query: `ministry`, `months`, `unit`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/leavers` | Leavers on line during the retention period (?archived=1 for those archived) <br><small>query: `archived`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/print/{doc}` | HR documents (PDF): statement, notice, attestation, or a case's certificate, order or decree (?id=&form=) <br><small>query: `lang`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/recruitment/plans` | The year's recruitment plan by ministry and job (?year=) <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/recruitment/plans` | Add a line to the recruitment plan | HR officer |
| `POST` | `/api/hr/recruitment/plans/approve` | Approve a ministry's recruitment plan (MoF HR) | HR officer |
| `GET` | `/api/hr/recruitment/requests` | Recruitment requests with their analysis | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/recruitment/requests` | Ask to fill vacant, funded posts; the need is analysed | HR officer |
| `POST` | `/api/hr/recruitment/requests/{id}/decision` | Approve or reject a recruitment request (MoF HR) | HR officer |
| `GET` | `/api/hr/recruitment/offers` | Job offers and calls for applications | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/recruitment/offers` | Prepare a job offer from an approved request, linked to the job sheet | HR officer |
| `POST` | `/api/hr/recruitment/offers/{id}/status` | Launch the call, close and rank, or complete an offer | HR officer |
| `GET` | `/api/hr/recruitment/offers/{id}/candidates` | Candidates of an offer, ranked | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/recruitment/offers/{id}/candidates` | Register a candidate | HR officer |
| `POST` | `/api/hr/recruitment/candidates/{id}/score` | Screening and scores of a candidate | HR officer |
| `POST` | `/api/hr/recruitment/candidates/{id}/hire` | Hire a selected candidate (an HR action the ministry approves and signs) | HR officer |
| `GET` | `/api/hr/careers/paths` | Career paths with their steps | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/careers/paths` | Create or change a career path (MoF HR) | HR officer |
| `POST` | `/api/hr/careers/assign` | Put an employee on a career path | HR officer |
| `GET` | `/api/hr/careers/seniority` | Seniority in service, grade and post, with the last appraisal | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/careers/advancement` | Staff eligible for advancement (ADVANCEMENT rule) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/careers/aptitude` | Aptitude list of high potentials | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/careers/appraisals` | Appraisals (?period=&employeeNo=) <br><small>query: `employeeNo`, `period`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/careers/appraisals` | Record a half-yearly or yearly appraisal | HR officer |
| `POST` | `/api/hr/careers/appraisals/{id}/decision` | Validate or return an appraisal (the ministry) | Ministry approver |
| `GET` | `/api/hr/careers/mobility` | Mobility plans with their items (?year=) <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/careers/mobility` | Add an item to the mobility plan, tied to a course if any | HR officer |
| `POST` | `/api/hr/careers/mobility/{id}/approve` | Approve a mobility plan (the ministry) | Ministry approver |
| `GET` | `/api/hr/careers/succession` | Key posts with holders, retirement dates and successors | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/careers/succession` | Name a successor for a key post | HR officer |
| `GET` | `/api/hr/training/needs` | Training needs from ministries (?year=) <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/training/needs` | Submit a training need | HR officer |
| `GET` | `/api/hr/training/plan` | The year's training plan and courses (?year=) <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/training/courses` | Create or change a course of the plan (MoF HR) | HR officer |
| `POST` | `/api/hr/training/plan/{year}/approve` | Approve the year's training plan (MoF HR) | HR officer |
| `POST` | `/api/hr/training/courses/{id}/enrol` | Register an employee for a course | HR officer |
| `GET` | `/api/hr/training/enrolments` | Registrations and results (?courseId=&employeeNo=&year=) <br><small>query: `courseId`, `employeeNo`, `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/training/enrolments/{id}/result` | Record attendance, test, evaluation and feedback | HR officer |
| `GET` | `/api/hr/leave/monitor` | Individual leave monitoring: balances, permissions, on leave now, alerts | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/leave/kinds` | Kinds of leave with their limits, documents and approval chains (LEAVE rule) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/portal/requests` | Portal requests for HR to handle <br><small>query: `status`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/portal/requests/{id}/decide` | HR approves (and carries out) or rejects a portal request | HR officer |
| `GET` | `/api/hr/portal/news` | News, memos and events published by HR | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/portal/news` | HR publishes news, a memo or an event | HR officer |
| `POST` | `/api/hr/portal/news/{id}/withdraw` | HR withdraws a news item | HR officer |
| `GET` | `/api/hr/portal/accounts` | Staff and their portal accounts <br><small>query: `ministry`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/portal/accounts` | Opens portal accounts with one-time passwords (one official, or a ministry) | HR officer |
| `GET` | `/api/hr/attendance/months` | The month's attendance tally per employee and its pay effect <br><small>query: `ministry`, `period`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/attendance/months/compute` | Computes the month's attendance tally | HR officer |
| `POST` | `/api/hr/attendance/months/validate` | Validates the month: deductions and overtime become approved variations of the next payroll month | HR officer |
| `GET` | `/api/hr/attendance/employees/{no}` | One employee's month, day by day <br><small>query: `period`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/attendance/clockings` | Clockings received <br><small>query: `employee`, `period`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/attendance/import` | Loads a file of clockings from a terminal that is not connected (all or nothing) | HR officer |
| `POST` | `/api/hr/attendance/manual` | HR records the attendance sheet of an employee | HR officer |
| `POST` | `/api/hr/positions/{id}/abolish` | Abolish a vacant position (history kept) | HR officer |
| `GET` | `/api/hr/ceilings` | Manpower ceilings by ministry and year, with positions held <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/ceilings` | Set a ministry's manpower ceiling for a year | HR officer |
| `GET` | `/api/hr/units` | Organisation structure: institutions, ministries, directorates, departments, sections, units | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/units` | Create or change an organisational unit (Ministry of Finance HR) | HR officer |
| `GET` | `/api/hr/job-families` | Job families | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/job-families` | Create or change a job family | HR officer |
| `GET` | `/api/hr/jobs` | Job catalogue (job classification) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/jobs` | Create or change a job with its job sheet and required skills | HR officer |
| `GET` | `/api/hr/jobs/{code}` | A job sheet: skills with holders, bridges, positions | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/job-bridges` | Record a bridge between two jobs | HR officer |
| `GET` | `/api/hr/skills` | Skills repository | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/skills` | Create or change a skill | HR officer |
| `GET` | `/api/hr/skills/search` | Staff holding given skills at a level or above (?skills=A,B&level=2) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/positions/{id}` | Change or reclassify a position: job, unit, category, grade, designation, funding, location | HR officer |
| `GET` | `/api/hr/positions/{id}/history` | Who held a position and when | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/status-codes` | Employee status codes | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/employees/{no}/record` | The full staff record: personal data, managers, skills, experience, documents, positions, history | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/employees/{no}/record` | Update a staff record with a reason; each change is kept. Only the data groups the user's party may amend (G1 central HR, G2 the employer) | HR officer |
| `POST` | `/api/hr/employees/{no}/record-requests` | Request a change to sovereign data (G3: names, birth, national ID…); central administration approves | HR officer |
| `GET` | `/api/hr/record-requests` | Requests to change sovereign data (?status=PENDING) <br><small>query: `status`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/record-requests/{id}/decision` | Central administration (P1) approves or rejects a sovereign-data request; a rejection needs a note | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/hr/data-groups` | Staff data groups G1–G4: which fields belong to each and which party may amend, request, approve or is informed | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/employees/{no}/skills` | Record or remove (level 0) a skill for an employee | HR officer |
| `POST` | `/api/hr/employees/{no}/experiences` | Record experience or a project | HR officer |
| `POST` | `/api/hr/employees/{no}/documents` | Add a staff document: scanned JPEG pages or an address in the document system | HR officer |
| `GET` | `/api/hr/documents/{id}` | View a staff document (logged; pages with the viewer's name) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/documents/{id}/print` | Printed copy of a staff document (PDF stamped with who printed it and when; logged) | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/workforce` | Workforce dashboard: staff by category, employment type, age, gender, education, ministry; retirements; positions | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/workforce/forecast` | Forecast of jobs and skills over a horizon (?years=5) <br><small>query: `years`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/reports/employees` | Employee listing with chosen columns and criteria (CSV with ?format=csv) <br><small>query: `format`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/reports/positions` | Position listing with all position data (CSV with ?format=csv) <br><small>query: `format`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/hr/leave` | Leave requests | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/hr/leave` | Request leave | HR officer |
| `POST` | `/api/hr/leave/{id}/decision` | Approve or reject leave | HR officer, Ministry approver |

## HR self-service portal

What a public employee does in the portal (own data, leave, payslips, requests, attendance, enrolment) and what a line manager does for the team.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/portal/home` | The official's home: leave left, last pay, requests in progress, news; for a manager, what waits for them | EMPLOYEE |
| `GET` | `/api/portal/record` | The official's own record: personal data, employment, skills, training, appraisals, career path, changes | EMPLOYEE |
| `POST` | `/api/portal/appraisals/{id}/comment` | The official's comment on their appraisal | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/portal/paths/{code}/agree` | The official agrees to their career path | EMPLOYEE |
| `GET` | `/api/portal/leave` | The official's leave balance and requests | EMPLOYEE |
| `POST` | `/api/portal/leave` | Leave filed by the official (to their line manager first), or by a manager for a member of the team | EMPLOYEE |
| `POST` | `/api/portal/leave/{id}/withdraw` | The official withdraws a leave request not yet decided | EMPLOYEE |
| `GET` | `/api/portal/payslips` | The official's payslips of approved runs | EMPLOYEE |
| `GET` | `/api/portal/payslips/{run}/print` | Prints the official's payslip (PDF with a verification code) <br><small>query: `lang`</small> | EMPLOYEE |
| `GET` | `/api/portal/pay-rules` | What each line of the payslip is, how it is calculated, and the income-tax bands | EMPLOYEE |
| `GET` | `/api/portal/opportunities` | Open courses, calls for applications, vacant posts, next step of the career path | EMPLOYEE |
| `GET` | `/api/portal/requests` | The official's requests | EMPLOYEE |
| `POST` | `/api/portal/requests` | A request: exit authorisation, training, loan, advance on premium, administrative document, change of personal data | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/portal/requests/{id}/withdraw` | The official withdraws a request still with the manager or HR | EMPLOYEE |
| `GET` | `/api/portal/requests/{id}/print` | Prints a document HR has issued (work or salary certificate, service record) <br><small>query: `lang`</small> | EMPLOYEE |
| `GET` | `/api/portal/news` | News, memos and events for the official | EMPLOYEE |
| `GET` | `/api/portal/attendance` | The official's attendance for a month, day by day <br><small>query: `period`</small> | EMPLOYEE |
| `GET` | `/api/portal/enrolment` | The official's biometric enrolment, appointments and the stations | EMPLOYEE |
| `POST` | `/api/portal/enrolment/appointments` | The official books an enrolment appointment | EMPLOYEE |
| `POST` | `/api/portal/enrolment/appointments/{id}/cancel` | The official cancels their appointment | EMPLOYEE |
| `GET` | `/api/portal/team` | Line manager: the team today | EMPLOYEE |
| `GET` | `/api/portal/team/schedule` | Line manager: the team's month day by day, absences and lateness <br><small>query: `period`</small> | EMPLOYEE |
| `GET` | `/api/portal/team/requests` | Line manager: the team's leave and requests | EMPLOYEE |
| `POST` | `/api/portal/team/leave/{id}/endorse` | Line manager endorses or refuses (with a reason) a leave request | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/portal/team/requests/{id}/decide` | Line manager endorses or refuses a request; an exit authorisation is decided here | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/portal/team/interviews` | Line manager records the annual interview; the ministry validates it | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/portal/team/evaluations` | Line manager: the team's evaluations | EMPLOYEE |
| `GET` | `/api/portal/team/development` | Line manager: the team's next career steps and the vacant posts | EMPLOYEE |
| `POST` | `/api/portal/team/memos` | Line manager publishes a memo to the team | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/portal/team/attendance` | Line manager records the attendance sheet of a team member (office without a terminal) |  |

## Payroll

Payroll runs, pay elements, variations, calendar, transfers and reports.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/payroll/runs` | Payroll runs | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/runs` | Calculate a payroll run: run number of the month, for the whole ministry, spending units or chosen employees; the consistency check runs first | Administrator, HR officer |
| `GET` | `/api/payroll/runs/{id}` | A payroll run with its lines, totals by element and transfers | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/runs/{id}/approve` | Approve a payroll run: reserves the lines, posts to the ledger, prepares the transfers | Treasury HQ |
| `GET` | `/api/payroll/employees` | Payroll employees <br><small>query: `limit`</small> | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/employees/summary` | Payroll employees summary | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/employees/{no}/biometric` | Record an enrolment by hand (only while the BIOMETRIC rule allows it) | HR officer |
| `GET` | `/api/payroll/runs/{id}/employees/{no}` | One employee's pay in a run, element by element (payslip) | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/runs/{id}/reports/{kind}` | Run report: register, cost, rejection, exceptions or elements (CSV with ?format=csv) <br><small>query: `format`</small> | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/transfers` | Payroll transfers (net pay per bank or wallet, cash, deductions, contributions) <br><small>query: `run`</small> | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/transfers/{id}/detail` | The credits behind a transfer: bank file, pay sheet or contributors (CSV with ?format=csv) <br><small>query: `format`</small> | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/transfers/{id}/send` | Send a transfer to the Central Bank of Syria (ISO 20022 pacs.008) | Administrator, Treasury HQ |
| `POST` | `/api/payroll/transfers/{id}/cash-paid` | Confirm cash salaries were paid by the paymasters | Regional Treasury, Treasury HQ |
| `GET` | `/api/payroll/employees/{no}/history` | An employee's pay month by month (approved runs) <br><small>query: `from`, `to`</small> | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/employees/{no}/earnings/{year}` | Statement of an employee's earnings for a year | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/employees/{no}/elements` | Pay elements assigned to an employee | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/employees/{no}/elements` | Assign a pay element to an employee | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/payroll/employees/{no}/elements/{eid}/end` | End an employee's pay element after a period | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/payroll/employees/{no}/pay-details` | How and where an employee is paid | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/payroll/elements` | Pay elements with their current, next and past rates | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/elements` | Create a pay element (MoF HR) | Administrator, HR officer |
| `POST` | `/api/payroll/elements/{code}/rates` | Set a pay element's rate from the first day of a month | Administrator, HR officer |
| `POST` | `/api/payroll/elements/{code}/active` | Activate or deactivate a pay element | Administrator, HR officer |
| `GET` | `/api/payroll/variations` | Payroll variations (one-off amounts for a month) <br><small>query: `period`, `status`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/variations` | Enter a variation for an employee and month | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/payroll/variations/{id}/decision` | Approve or reject a variation (the employee's ministry) | Ministry approver |
| `GET` | `/api/payroll/calendar` | Payroll calendar of a year <br><small>query: `year`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/calendar/{period}` | Set a month's cut-off and pay date, or close it | Administrator, HR officer |
| `GET` | `/api/payroll/channels` | Banks and wallets salaries are paid through <br><small>query: `format`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/reference` | Payroll reference data: position controls, jobs, status codes, elements, payment methods, institutions, disbursement centres, treasury offices, leave codes, calendar, pay scales | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/centres` | Create or change a disbursement centre | Administrator, HR officer |
| `POST` | `/api/payroll/leave-types` | Create or change a leave code | Administrator, HR officer |
| `POST` | `/api/payroll/calendar/{period}/runs` | Allow more than one payroll run in a month | Administrator, HR officer |
| `GET` | `/api/payroll/consistency` | Payroll data consistency check for a ministry and month (?ministryId=&period=) <br><small>query: `ministryId`, `period`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/changes` | Changes affecting pay since the last approved run (?ministryId=), reference level and per employee <br><small>query: `ministryId`, `since`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/alerts/contract-end` | Contracts ending before the next pay run, with the pro-rated last month | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/variation-batches` | Variations entered for groups of employees | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/variation-batches` | Enter a variation for a group of employees (approved together) | Administrator, HR officer |
| `POST` | `/api/payroll/variation-batches/{id}/decision` | Approve or reject a group variation | Ministry approver |
| `GET` | `/api/payroll/reports/pay-by-period` | Pay and allowances by pay period and institution (?from=&to=&ministries=) <br><small>query: `from`, `to`</small> | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/reports/deductions-by-period` | Deductions by pay period and institution (?from=&to=&ministries=) <br><small>query: `from`, `to`</small> | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/reports/centres` | Listing of disbursement centres | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/reports/cost-codes` | Listing of cost codes: budget lines payroll charges, releases and institutions <br><small>query: `year`</small> | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/runs/{id}/variance` | Month-on-month variance of a run against the previous approved month | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/analysis/wage-bill` | Wage-bill analysis by ministry, period, category, employment type, grade, job, gender or unit <br><small>query: `category`, `from`, `groupBy`, `ministry`, `to`, `unit`</small> | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/models` | Compensation models | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/models` | Create or change a compensation model | Administrator, HR officer |
| `POST` | `/api/payroll/models/{code}/apply` | Assign a model's elements to the employees selected | Administrator, HR officer |
| `GET` | `/api/payroll/simulations` | Saved payroll simulations | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/simulations` | Simulate the wage bill under assumptions (save to keep it) | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, Treasury HQ |
| `GET` | `/api/payroll/simulations/compare` | Compare saved simulations (?ids=1,2) | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payroll/increases` | Salary increase sessions with their steps and deadlines | Administrator, Auditor, Budget Directorate, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payroll/increases` | Open a salary increase session | Administrator, HR officer |
| `POST` | `/api/payroll/increases/{id}/step` | Move a salary increase session on: submit, cost, approve, apply or reject | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/payroll/print/{report}` | Printed payroll report (PDF): register, rejection, consistency, changes, earnings, paysheet <br><small>query: `lang`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Debt and aid

Debt and aid management: lenders, agreements and tranches, disbursements, amounts due and bills, debt service paid through the Treasury, guarantees and calls, loans given, aid, receivables, analysis, reports, budget proposals and the external debt management system.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/debt/overview` | Debt stock, undisbursed, contingent liabilities, amounts due and the work waiting | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/debt/reference` | Ministries and the Ministry of Finance budget lines, for the debt screens | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/debt/lenders` | Lenders and their particulars | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/lenders` | Create or change a lender | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/instruments` | Agreements with disbursed and outstanding amounts (filter by kind, status) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/instruments` | Record an agreement with its tranches (to be validated by another officer) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/import` | Import agreements from a spreadsheet (one line per tranche) | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/instruments/{id}` | An agreement: tranches, changes, fees, waivers, disbursements, drawdown plan, amounts due, revisions, payment requests | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/instruments/{id}` | Change an agreement still to validate | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/tranches` | Add a tranche to an agreement still to validate | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/validate` | Validate (and sign) or cancel an agreement – never by the officer who recorded it | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/close` | Close an agreement (e.g. a guarantee released) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/drawdowns` | Revise the drawdown plan (a new revision; earlier ones are kept) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/schedule` | Recalculate the service schedule from the terms (new revision) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/aid-lines` | Budget lines financed by an aid agreement | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/instruments/{id}/calls` | Record a call on a guarantee | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/tranches/{id}/amend` | Amend a tranche: addition, cancellation, status, fee, waiver or moratorium, terms | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/tranches/{id}/obligations` | Enter an amount due by hand | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/tranches/{id}/disbursements` | Record a disbursement received (posts to the TSA or special account) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/tranches/{id}/loan-disbursement` | Request the Treasury to disburse a loan given by the government | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/obligations` | Amounts due with what is paid (from, to, side, open, government) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/obligations/{id}/billing` | Record the lender's bill for an amount due | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/obligations/{id}/payment-request` | Prepare the payment request (funds checked and reserved) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/obligations/{id}/payments` | Record an amount rescheduled or written off (or paid by a guaranteed beneficiary) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/obligations/{id}/repayment` | Record a repayment advice from a borrower (loans given) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/billing/import` | Import a lender's billing file | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/disbursements/{id}/reverse` | Reverse a disbursement recorded in error (another officer) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/disbursements/{id}/match` | Match a disbursement to the credit on the Central Bank statement | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/bank-credits` | Credits on the bank statements not yet matched | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/debt/payment-requests` | Payment requests for debt service, calls and loans given <br><small>query: `status`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/payment-requests/{id}/decision` | Authorise and sign, or decline (Treasury HQ) | Treasury HQ |
| `POST` | `/api/debt/payment-requests/{id}/cancel` | Withdraw a request not yet authorised | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/payment-requests/{id}/send` | Send an authorised request to the Central Bank (never paid twice) | Administrator, Treasury HQ |
| `POST` | `/api/debt/arrears` | Register the arrears at a date | Accountant (general ledger), Debt officer (Debt Management Department) |
| `GET` | `/api/debt/calls` | Calls on guarantees | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/calls/{id}/verify` | Verify a call and ask the Treasury to pay, or reject it (another officer) | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/invoices` | Issue the invoices of loans given due up to a date (registered as receivables) | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/receivables` | Receivables: expected disbursements, instalments invoiced, recoveries <br><small>query: `status`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/receivables/transfer` | Transfer the drawdown plans in force to the receivables | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/aid-memo` | Aid received outside the Treasury (memorandum items) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/aid-memo` | Record aid in kind or paid directly by a donor | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/aid-assets` | Record the assets a beneficiary reports as acquired with aid | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/special-accounts` | Special accounts of loans and grants with their movements | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/special-accounts` | Open a special account (sub-account of the TSA) | Debt officer (Debt Management Department) |
| `GET` | `/api/debt/ceilings` | Annual borrowing ceilings | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/ceilings` | Set a borrowing ceiling from the budget law (Budget Directorate) | Budget Directorate |
| `GET` | `/api/debt/macro` | GDP, exports, revenue and reserves used for the indicators | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/macro` | Record a year's macro figures with their source | Budget Directorate, Debt officer (Debt Management Department) |
| `GET` | `/api/debt/proposals` | Forecasts sent to the Budget Directorate <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/proposals` | Send next year's forecasts to the Budget Directorate | Debt officer (Debt Management Department) |
| `POST` | `/api/debt/proposals/{id}/decision` | Record a proposal in the budget or return it (Budget Directorate) | Budget Directorate |
| `GET` | `/api/debt/reports` | The debt and aid reports and their parameters | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/debt/reports/{key}` | Run a report (on screen or ?format=csv) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/analysis/new-borrowing` | Impact of a new loan on service, stock and indicators | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Treasury HQ |
| `GET` | `/api/debt/analysis/sensitivity` | Sensitivity to an interest-rate rise and a depreciation (rateBp, fxPct) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/debt/query` | Datasets, fields and totals available to ad-hoc queries | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/debt/query` | Run an ad-hoc query (listed fields only; ?format=csv) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Treasury HQ |
| `POST` | `/api/v1/debt/instruments` | External debt management system: send agreements, plans and schedules, online or in a batch (API key, Idempotency-Key) | Anyone (no sign-in) |
| `GET` | `/api/v1/debt/transactions` | External debt management system: disbursements and payments recorded since a date (API key) <br><small>query: `since`</small> | Anyone (no sign-in) |

## Pensions

Pension cases, pensioners, monthly pension runs, overpayments, forecast and reports.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/pensions/cases` | Pension cases, open ones first, with their calculation | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/pensions/cases` | Prepare a retirement, disability or survivor case (HR) | HR officer |
| `POST` | `/api/pensions/cases/{id}/verify` | Verify or reject a case (pension officer) | Pension officer |
| `POST` | `/api/pensions/cases/{id}/approve` | Authorise or reject a case (Treasury HQ, signed); the exit must be approved | Treasury HQ |
| `GET` | `/api/pensions/pensioners` | Pensioners with current amount, last proof of life and amount owed | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/pensions/pensioners/{no}` | A pensioner: amounts over time, lump sums, overpayments, payments | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/pensions/pensioners/{no}/finalise` | Finalise a provisional pension (arrears and gratuity) | Pension officer |
| `POST` | `/api/pensions/pensioners/{no}/death` | Record a pensioner's death | Pension officer |
| `POST` | `/api/pensions/pensioners/{no}/status` | Suspend or reinstate a pension | Pension officer |
| `POST` | `/api/pensions/pensioners/{no}/life-certificate` | Record a paper life certificate | Pension officer |
| `POST` | `/api/pensions/pensioners/{no}/overpayments` | Record an overpayment to recover by monthly deduction | Pension officer |
| `POST` | `/api/pensions/overpayments/{ref}/refund` | Record money paid back against an overpayment | Pension officer, Treasury HQ |
| `POST` | `/api/pensions/overpayments/{ref}/write-off` | Write off what cannot be recovered (Treasury HQ) | Treasury HQ |
| `GET` | `/api/pensions/runs` | Monthly pension runs | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/pensions/runs` | Calculate the pension run of a month (pension officer) | Pension officer |
| `GET` | `/api/pensions/runs/{id}` | A pension run with its lines and transfers | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/pensions/runs/{id}/approve` | Approve a pension run: posts, books recoveries, prepares transfers (Treasury HQ) | Treasury HQ |
| `GET` | `/api/pensions/transfers/{id}/detail` | The credits behind a pension transfer: bank file or pay sheet (CSV with ?format=csv) <br><small>query: `format`</small> | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/pensions/transfers/{id}/send` | Send a pension transfer to the Central Bank of Syria | Administrator, Treasury HQ |
| `POST` | `/api/pensions/transfers/{id}/cash-paid` | Confirm cash pensions were paid | Regional Treasury, Treasury HQ |
| `GET` | `/api/pensions/forecast` | Pension liability forecast for budget planning (?years=5); an estimate with its method <br><small>query: `years`</small> | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/pensions/report` | Pension report for a range of months (?from=2027-01&to=2027-03) <br><small>query: `from`, `to`</small> | Administrator, Auditor, HR officer, Pension officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Biometrics

Results from the biometric identification system, duplicate cases, proof of life and enrolment stations.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/biometrics/appointments` | Enrolment appointments <br><small>query: `status`</small> | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/biometrics/appointments` | HR books an enrolment appointment for an employee | HR officer |
| `POST` | `/api/biometrics/appointments/{id}/schedule` | HR sets the time of an appointment | HR officer |
| `POST` | `/api/biometrics/appointments/{id}/cancel` | HR cancels an appointment | HR officer |
| `GET` | `/api/biometrics/startup` | Start-up enrolments still to validate, with their checks | Administrator, Auditor, HR officer, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/biometrics/startup/validate` | MoF HR validates start-up enrolments | HR officer |
| `POST` | `/api/v1/biometrics/enrolments` | Identification system: report an enrolment and any match with other employees (API key, Idempotency-Key) | Anyone (no sign-in) |
| `POST` | `/api/v1/biometrics/verifications` | Identification system: report a proof of life (API key, Idempotency-Key) | Anyone (no sign-in) |
| `GET` | `/api/biometrics/overview` | Enrolment, duplicate cases, proof of life and the rule in force | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/biometrics/cases` | Duplicate cases (?status=OPEN|CLEARED|CONFIRMED) <br><small>query: `status`</small> | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/biometrics/cases/{id}/decision` | Clear or confirm a duplicate case (MoF HR) | HR officer |
| `GET` | `/api/biometrics/activity` | Latest enrolments and verifications | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/biometrics/employees/{no}` | An employee's enrolments and verifications | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/biometrics/stations` | Enrolment stations | Administrator, Auditor, HR officer, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/biometrics/stations` | Register an enrolment station (administrator) | Administrator |
| `POST` | `/api/biometrics/stations/{id}/active` | Activate or deactivate a station | Administrator |
| `POST` | `/api/demo/biometric-station` | Demonstration only: simulated enrolment station | Administrator, HR officer |

## Reports

Budget execution, payments and results indicators.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/reports/budget-execution` | Budget execution by ministry, line and quarter <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), DEV_PARTNER, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/reports/payments` | Payments report <br><small>query: `format`, `from`, `to`</small> | Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/indicators` | Results indicators for the project | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Audit

Audit trail, chain and signature verification, exceptions.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/security/trail` | The audit trail by date: every access, every change to data (before and after) or every business event <br><small>query: `format`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/audit` | Audit trail (filter by entity) <br><small>query: `entity`, `entityId`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/audit/verify` | Verify the hash chain of the whole audit trail | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/signatures/verify` | Verify every electronic signature | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/documents/{id}/signatures` | Electronic signatures on a request, each verified | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/audit/search` | Search the audit trail <br><small>query: `action`, `actor`, `entity`, `format`, `from`, `limit`, `to`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/audit/exceptions` | Exceptions: overrides, after-hours approvals, rejections | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |

## Printing

Printed forms with verification codes.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/sub-warrants/batch/{batch}/print` | The sub-warrants of a batch printed together, one per page (PDF/A) <br><small>query: `lang`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/budget-book` | The Budget Book (PDF/A): summaries by ministry, economic chapter, function and programme; one section per MDA (?year= or ?version=&lang=) <br><small>query: `lang`, `version`, `year`</small> | Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/print/{form}/{id}` | Printed form as PDF, in the requested language, with a verification code <br><small>query: `lang`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), EMPLOYEE, Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/print/{form}/{id}/history` | Who printed which copy of a form, and when | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Administration

Users, organisations, rules, country pack, data loading.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/pack` | The country pack in use (name, currency, languages) | Anyone (no sign-in) |
| `GET` | `/api/currency` | Redenomination settings and exchange rates | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/loaders/{kind}` | Bulk-load reference data (CSV) | Administrator |
| `GET` | `/api/rules` | Effective-dated business rules | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/rules` | Add a rule value from a date (validated, audited) | Administrator |
| `GET` | `/api/messages` | Outbound emails and SMS with their status <br><small>query: `ref`, `status`</small> | Any signed-in user |
| `POST` | `/api/messages/{id}/retry` | An administrator sends a message again | Administrator |
| `GET` | `/api/config` | Client configuration, read before sign-in: demonstration mode, sandbox link, single sign-on, inactivity time | Anyone (no sign-in) |
| `GET` | `/api/users` | User accounts | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/users` | Create a user account | Administrator |
| `GET` | `/api/orgs` | Organisations: ministries, units, treasuries | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/users/{id}` | Change a user's role, organisation or status | Administrator |
| `POST` | `/api/users/{id}/access` | Put an account in a user group (RFP 2.1.7) and give it a CRUD access profile, or none | Administrator |
| `GET` | `/api/user-groups` | The user groups of RFP 2.1.7, the roles each may hold and their members | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/access-profiles` | CRUD access profiles: Create, Read, Update, Delete rights by module | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/access-profiles` | Create an access profile | Administrator |
| `POST` | `/api/access-profiles/{code}` | Change an access profile's names or rights | Administrator |
| `POST` | `/api/access-profiles/{code}/delete` | Delete an access profile that no account uses | Administrator |
| `GET` | `/api/messaging/templates` | E-mail and SMS templates by event, channel and language | Any signed-in user |
| `POST` | `/api/messaging/templates` | Create or change a template | Administrator |
| `POST` | `/api/messaging/templates/preview` | Preview a template with sample values | Administrator |

## Data migration

Loading legacy data with dry runs and rollback.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/migration/kinds` | What can be migrated, and the order | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/migration/batches` | Migration batches with their results | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `GET` | `/api/migration/templates/{kind}` | Template file for a kind of data | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/migration/{kind}` | Load a file: dry run or real load, with a row-by-row report | Administrator |
| `POST` | `/api/migration/batches/{id}/rollback` | Roll back a batch | Administrator |

## Integration

Interfaces: OAuth 2.0 client credentials, keys and their rotation, versioning, inbound and outbound messages and their log.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `POST` | `/api/v1/attendance/clockings` | Inbound clockings from the attendance terminals (API key; Idempotency-Key header) | Anyone (no sign-in) |
| `POST` | `/api/v1/moad/personnel` | Inbound personnel records from the civil service system (API key; Idempotency-Key header) | Interface client with an API key |
| `GET` | `/api/integration/messages` | Interface message log <br><small>query: `correlationId`, `direction`, `partner`, `status`</small> | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/integration/messages/{id}` | One message with its payload and attempts | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/integration/summary` | Interface health summary | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/oauth/token` | OAuth 2.0 token endpoint, client credentials grant (RFC 6749 §4.4): HTTP Basic client_id:client_secret or form fields; a 15-minute bearer token limited to the scopes asked for | Anyone (no sign-in) |
| `GET` | `/api/v1/meta` | Partner API version (semantic versioning), the minor versions served together, the deprecation window, authentication methods and data formats | Anyone (no sign-in) |
| `GET` | `/api/integration/clients` | Interface clients, their scopes, key version and age, and whether key rotation is due | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/integration/clients/{id}/rotate` | Rotate a client's key: the new key is shown once, the old one keeps working during the overlap, its tokens stop at once | Administrator |
| `POST` | `/api/integration/clients/{id}/certificate` | Register the SHA-256 fingerprint of a client's TLS certificate for mutual TLS (or null to remove it) | Administrator |
| `GET` | `/api/v1/transparency/budget-execution` | Syria Budget Transparency Portal: original and revised budget, commitments and payments by ministry and economic chapter (OAuth token or API key, scope transparency.read) | Anyone (no sign-in) |
| `POST` | `/api/integration/messages/{id}/retry` | Retry a failed message | Administrator, Treasury HQ |
| `GET` | `/api/moad/match` | Match personnel records against payroll | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/v1/reference` | Reference datasets available to partner systems (scope reference.read) | Interface client with an API key |
| `GET` | `/api/v1/reference/{dataset}` | One reference dataset with its version (ETag; If-None-Match answers 304) | Interface client with an API key |
| `GET` | `/api/integration/webhooks` | Webhook subscriptions and their deliveries | Administrator, Auditor, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/integration/webhooks` | Subscribe a partner to events; the signing secret is shown once | Administrator |
| `POST` | `/api/integration/webhooks/{id}/stop` | Stop a subscription | Administrator |
| `POST` | `/api/integration/webhooks/run` | Announce reference-data changes and deliver due webhooks now | Administrator |
| `GET` | `/api/integration/interfaces` | The interface catalogue (RFP Section 2.17) with each interface's status | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Offline

Offline work (RFP 2.18): device queues, the sync dashboard and the exception queue.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `POST` | `/api/me/offline-sync` | A device reports its offline queue after synchronising (every 15 minutes while connected) | Any signed-in user |
| `POST` | `/api/me/offline-exceptions` | A device reports an offline item the server refused, or the user discarded, with the version captured offline | Any signed-in user |
| `GET` | `/api/offline/status` | Sync dashboard: devices, queued items, overdue devices and the exception queue with both versions | Administrator, Auditor, Help desk, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/offline/exceptions/{id}/decision` | Close an offline exception after review: resolve or drop, with a note | Administrator, Help desk |

## Accounts payable

Item Master, invoices and the supplier claims portal, commitment increases, vendor enquiry and history, authorisation reversal, cancellation of payment orders, cheques, cash disbursement advices, payment freezes, payment data and the year end (FP 4).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/items` | Item Master: items on UNSPSC codes with their indicative prices (search, segment) <br><small>query: `all`, `format`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/items` | Add an item, or change it (a price change needs a reason and is kept) | Administrator, Budget Directorate, Procurement officer |
| `POST` | `/api/items/costing` | Cost items at their indicative prices | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, Treasury HQ |
| `GET` | `/api/items/variance` | Prices paid against indicative prices, by item <br><small>query: `format`</small> | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/items/{code}/history` | An item's price history | Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/items/{code}/deactivate` | Withdraw an item from use | Administrator, Budget Directorate, Procurement officer |
| `GET` | `/api/invoices` | Invoices (claims): lodged, registered or rejected, with their payment request and order <br><small>query: `commitment`, `format`</small> | Administrator, Auditor, Financial Controller, Ministry approver, Regional Treasury, Spending unit, SUPER_USER, SUPPLIER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/invoices` | Register an invoice against a purchase order or general expense requisition (or a claim lodged on the portal) | Spending unit |
| `POST` | `/api/invoices/{id}/reject` | Reject a claim lodged on the portal, with a reason | Spending unit |
| `GET` | `/api/portal/orders` | Supplier portal: the supplier's own purchase orders and requisitions open to invoicing | SUPPLIER |
| `POST` | `/api/portal/claims` | Supplier portal: lodge an invoice | SUPPLIER |
| `GET` | `/api/commitment-increases` | Proposed and decided increases of commitments | Administrator, Auditor, Ministry approver, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/commitment-increases` | Propose an increase of a commitment for a difference in quantity or price (checked against the funds) | Spending unit |
| `POST` | `/api/commitment-increases/{id}/decision` | Approve (signed) or reject an increase | Ministry approver |
| `GET` | `/api/suppliers/enquiry` | Vendor enquiry with predictive text and wild cards (* and ?) on all the listed fields | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/suppliers/{id}/history` | A vendor's business history year by year | Accountant (general ledger), Administrator, Auditor, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/documents/{id}/reverse-authorisation` | Reverse a claim's authorisation before its payment data has gone to payment | Treasury HQ |
| `POST` | `/api/payment-orders/{id}/cancel` | Cancel a payment order (mistake, frozen account, invalid data, administrative decision) | Treasury HQ |
| `POST` | `/api/payment-orders/{id}/manual-cheque` | Record a cheque drawn by hand (unique number) | Treasury HQ |
| `GET` | `/api/payables/sub-warrants` | Sub-warrant and sub-sub-warrant limits, amounts in payment and paid, balances <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payables/awaiting` | Payment orders waiting for a cheque or a cash advice (method=CHEQUE|CASH) <br><small>query: `method`</small> | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/payables/analysis` | Payment data by type, method, unit, period, classification, region or ministry <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/cheque-registers` | Cheque registers by bank account and year | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cheque-registers` | Open a cheque register with its starting number | Treasury HQ |
| `GET` | `/api/cheques` | Cheques issued, cleared or void <br><small>query: `batch`, `format`</small> | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cheques/print` | Print cheques for selected payment orders, numbered in sequence | Treasury HQ |
| `POST` | `/api/cheques/clear` | Mark cheques cleared by the bank | Accountant (general ledger), Treasury HQ |
| `GET` | `/api/cheque-batches/{id}` | A cheque print batch (Cheque Usage report) | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/bank-branches` | Bank branches for cash disbursement advices, and whether their link is reliable | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/cash-advices` | Cash disbursement authorisations | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cash-advices` | Prepare a cash disbursement authorisation to a bank branch | Regional Treasury, Treasury HQ |
| `POST` | `/api/cash-advices/{id}/send` | Send the advice (electronically, or printed for the courier); cash is released | Treasury HQ |
| `GET` | `/api/payment-freezes` | Payment freezes, active and lifted | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/payment-freezes` | Freeze payments by vendor, invoice, unit, classification, amount or all (password asked again) | SUPER_USER, Treasury HQ |
| `POST` | `/api/payment-freezes/{id}/lift` | Unfreeze payments (super user, password asked again) | SUPER_USER |
| `GET` | `/api/year-end/status` | Where the year end stands | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/year-end/reports/{report}` | Year-end expenditure reports (by_unit, by_agency, by_classification, by_vendor, by_contract, vendor_history, unit_reconciliation, bank_reconciliation) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/year-end/purge-report` | Audit report of the invoices moved off line <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/year-end/opening-balances` | Opening balances carried to a year | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/year-end/mark` | Mark the payment orders completed in a year | Treasury HQ |
| `POST` | `/api/year-end/purge` | Move a past year's finished invoices off line, keeping a summary | Treasury HQ |
| `POST` | `/api/year-end/carry-forward` | Carry the balances of asset and liability accounts to the new year | Treasury HQ |

## Fiscal reporting

Daily, five-day and monthly fiscal reports, funds and commitment reports by type of sub-warrant, vendor and contract reports, and analytics with slicers (FP 7).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/fiscal/reports` | The fiscal reports the user may run | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/fiscal/reports/{report}` | A fiscal report (sections with headings, sub-totals and totals); ?format= downloads a section (?section=) as CSV, Excel, Word, HTML, XML, JSON or PDF/A <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/analytics` | Datasets the user may analyse, with their dimensions and measures | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/analytics/{dataset}` | Figures of a dataset by one or two dimensions, filtered by slicers (?filters= JSON), with slicer values and names <br><small>query: `by`, `by2`, `filters`, `format`, `measures`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/fiscal/units` | Spending units the user may report on | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Financial Controller, Ministry approver, Procurement officer, Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/fiscal/watchlist` | Classifications under continuous monitoring | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/fiscal/watchlist` | Add a classification to the watch list (Treasury HQ) | Treasury HQ |
| `POST` | `/api/fiscal/watchlist/{code}/delete` | Remove a classification from the watch list | Treasury HQ |
| `GET` | `/api/fiscal/code-map` | Revenue codes paired with last year's codes <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/fiscal/code-map` | Pair a revenue code with last year's code | Administrator, Budget Directorate, Revenue officer (cashier) |
| `GET` | `/api/fiscal/code-maps` | Code maps of a year: how last year's codes became this year's, by segment | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/fiscal/code-maps` | Record a renamed, split, merged or excluded code | Accountant (general ledger), Administrator, Budget Directorate, Revenue officer (cashier) |
| `POST` | `/api/fiscal/code-maps/{id}/delete` | Remove a code map | Accountant (general ledger), Administrator, Budget Directorate, Revenue officer (cashier) |
| `GET` | `/api/fiscal/restatement` | Year against the previous year restated in this year's codes, by segment, in pounds or another currency <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Accounting core

Accounting calendar and adjustment period, chart maintenance and roll-up, regional batches, the daily close and daily trial balance, the balance of budget execution and fiscal years (GS 1.1, 1.2, 1.4).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/accounting/calendar` | The accounting calendar of a year: its periods, the adjustment period and their status <br><small>query: `year`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/calendar` | Confirm a year's calendar; the open-ended adjustment period is added | Treasury HQ |
| `POST` | `/api/accounting/calendar/preview` | Check a calendar definition (month, quarter, week or user-defined periods) without saving it | Accountant (general ledger), Treasury HQ |
| `GET` | `/api/accounting/days` | Days with entries and their close, with the TSA balance and the difference with the Central Bank <br><small>query: `from`, `to`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/days/close` | Close every open day up to a date (signed), with the balance on the Central Bank's statement | Treasury HQ |
| `GET` | `/api/accounting/daily-trial-balance` | Daily trial balance of a day, with the cash control accounts added up to the TSA position <br><small>query: `date`, `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/accounting/budget-execution` | Monthly balance of budget execution by accounts, with the extra-balance accounts apart <br><small>query: `format`, `month`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/accounting/regional/batches` | Batches received from regional treasury systems <br><small>query: `governorate`, `status`</small> | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/regional/batches` | Send a regional batch (JSON, or CSV in `csv`): every total, count and hash is checked | Regional Treasury, Treasury HQ |
| `GET` | `/api/accounting/regional/batches/{id}` | A regional batch: control record, records, errors and the report at the end of posting | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/accounting/regional/batches/{id}/exceptions` | Expenditure accounts whose running balance or commitments exceed the year-to-date warrants <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/regional/batches/{id}/post` | Post a valid batch to the central and local ledgers | Treasury HQ |
| `GET` | `/api/accounting/regional/local-ledger` | The local ledger of a governorate (local budget accounts) <br><small>query: `format`, `from`, `governorate`, `to`</small> | Accountant (general ledger), Administrator, Auditor, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/accounting/regional/sample` | A SAMPLE regional batch, sealed with its control totals and hashes <br><small>query: `batchNo`, `date`, `governorate`</small> | Regional Treasury, Treasury HQ |
| `GET` | `/api/accounting/years` | Fiscal years: open (two at a time), prepared, closed; adjustment periods; archives | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/years/{year}/prepare` | Prepare the accounts of a year: calendar confirmed, accounts retired from it | Treasury HQ |
| `GET` | `/api/accounting/years/{year}/revenue-months` | Revenue collected and refunded by classification and month, recorded at the year-end close <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/accounting/years/{year}/opening-balances` | Opening balances carried forward to a year (the State Consolidated Fund among them) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/accounting/years/{year}/purge` | Summarise, archive and purge the detail entries of a locked year | Treasury HQ |
| `POST` | `/api/accounting/years/{year}/restore` | Restore a purged year's detail entries from its archive | Treasury HQ |

## Cash management

Expenditure plans (funds and cash requirements), the cash-flow forecasting model, revenue forecasts, year-end rollover and the cash management reports (FP 5).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/cash/expenditure-plans` | Monthly funds and cash requirements by budget classification (line) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, Revenue officer (cashier), Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cash/expenditure-plans` | Enter a line's 12-month funds and cash requirements (in its currency for overseas classifications) | Ministry approver, Spending unit, Treasury HQ |
| `GET` | `/api/cash/forecast` | Cash-flow forecast of the forecasting model beside the plan (advisory) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, Revenue officer (cashier), Spending unit, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/cash/revenue-forecasts` | Monthly revenue forecasts by source and revenue classification | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/cash/revenue-forecasts` | Enter a 12-month revenue forecast (governorate treasury, Revenue Department or Central Treasury) | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `POST` | `/api/cash/revenue-forecasts/import-plans` | Take the Revenue Department's forecasts from its approved revenue plans | Revenue officer (cashier), Treasury HQ |
| `POST` | `/api/cash/rollover` | Year-end rollover: bank balances to the new year; plans and forecasts copied if asked | Treasury HQ |
| `GET` | `/api/cash/history` | Five years of plans, forecasts and actuals | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/cash/reports/{report}` | Cash management reports (revenue_forecast, funds_requirement, cash_requirement, financial_position, cash_availability, bank_month, bank_year, unspent_summary, unspent_detail, daily_withdrawals, ytd_receipts) <br><small>query: `format`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Ministry approver, Regional Treasury, Revenue officer (cashier), SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Help desk

Supplier and citizen enquiries.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/helpdesk/tickets` | Enquiries from suppliers and citizens <br><small>query: `status`</small> | Administrator, Auditor, Help desk, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/helpdesk/tickets/{id}/answer` | Answer an enquiry | Help desk |

## Service desk

Incidents and service requests from SIFMIS users: knowledge base, priorities, routing to support groups, service levels, reminders and escalation (GS 1.6.1).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/servicedesk/kb` | Knowledge-base articles, best matches first | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/servicedesk/kb` | Add a knowledge-base article (three languages) | Administrator, Help desk |
| `POST` | `/api/servicedesk/kb/{id}` | Change a knowledge-base article | Administrator, Help desk |
| `POST` | `/api/servicedesk/kb/{id}/feedback` | Record that an article was read, helpful or answered the question | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/servicedesk/tickets` | Tickets: yours, your support queue or all | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/servicedesk/tickets` | Log an incident or request; priority, group and due times are set from the rules | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/servicedesk/tickets/{id}` | A ticket with its history | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/servicedesk/tickets/{id}/act` | Assign, start, wait, resolve, close, reopen, transfer or add a note | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/servicedesk/dashboard` | Service levels: targets, results, late tickets, knowledge-base deflection | Administrator, Auditor, Help desk, SUPER_USER, TOP_MANAGEMENT |
| `POST` | `/api/servicedesk/sweep` | Run the reminders and escalations now (they also run every few minutes) | Administrator |

## Documents

Scanned and uploaded supporting documents on the content server, with their metadata and search (GS 1.5.13).

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/edm/documents` | Search documents by text, type, year, month, ministry, transaction or tag | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, HR officer, Ministry approver, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `POST` | `/api/edm/documents` | Upload a document to the content server with its metadata | Accountant (general ledger), Administrator, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, HR officer, Ministry approver, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, Treasury HQ |
| `GET` | `/api/edm/documents/{id}/content` | The file, checked against its hash <br><small>query: `download`</small> | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |
| `GET` | `/api/edm/meta` | Document types and the transactions documents attach to | Accountant (general ledger), Administrator, Auditor, Budget Directorate, Debt officer (Debt Management Department), Financial Controller, Help desk, HR officer, Ministry approver, Pension officer, Procurement officer, Regional Treasury, Revenue officer (cashier), Spending unit, Stores officer, SUPER_USER, TOP_MANAGEMENT, Treasury HQ |

## Public

The public portal: no sign-in.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/public/contracts` | Contract awards | Anyone (no sign-in) |
| `GET` | `/api/public/budget` | The budget and its execution, by ministry | Anyone (no sign-in) |
| `GET` | `/api/public/open-data` | Open data: budget, revenue or payments by a BC-CoA segment; ?format=csv|xml|json <br><small>query: `by`, `by2`, `dataset`, `filters`, `format`, `year`</small> | Anyone (no sign-in) |
| `GET` | `/api/public/regions` | Budget, payments and revenue by governorate <br><small>query: `year`</small> | Anyone (no sign-in) |
| `GET` | `/api/public/indicators` | Results indicators (monitoring and evaluation) | Anyone (no sign-in) |
| `GET` | `/api/public/iati.xml` | Externally financed activities as an IATI 2.03 activity file | Anyone (no sign-in) |
| `POST` | `/api/public/forms/verify` | Verify a printed form's code | Anyone (no sign-in) |
| `POST` | `/api/public/helpdesk` | Send an enquiry to the help desk | Anyone (no sign-in) |
| `POST` | `/api/public/helpdesk/status` | Follow an enquiry | Anyone (no sign-in) |
| `POST` | `/api/public/receipts/verify` | Verify a receipt | Anyone (no sign-in) |
| `GET` | `/api/public/calendar/{token}` | A user's private calendar feed (iCalendar), by its secret address | Anyone (no sign-in) |
| `GET` | `/api/public/pki/ca.pem` | The certification authority's certificate | Anyone (no sign-in) |
| `GET` | `/api/public/pki/crl.pem` | The certificate revocation list | Anyone (no sign-in) |

## Monitoring

Health and metrics.

| Method | Path | What it does | Who may call it |
|---|---|---|---|
| `GET` | `/api/health` | Liveness: the service answers | Anyone (no sign-in) |
| `GET` | `/api/health/deep` | Readiness: database, migrations, Central Bank link (503 when not ready) | Anyone (no sign-in) |
| `GET` | `/api/metrics` | Prometheus metrics (bearer METRICS_TOKEN) | Monitoring, with the metrics token |
| `GET` | `/api/openapi.json` | This API description (OpenAPI 3.1) | Anyone (no sign-in) |

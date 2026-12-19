# Revenue management (FMIS, first version)

Sharing rates, plans, banks, collectors and taxpayers in the demonstration data are
**samples**.

## Reference data
- **Revenue codes:**
  - tax or non-tax;
  - central, local or shared budget;
  - shared automatically or by hand;
  - a fixed "Unclassified receipts" code (9999).
- **Governorates and tax offices.**
- **Collectors of public monies:** a collector is deleted only if never used, otherwise ended
  with the history kept.
- **Revenue-collecting banks:** deleted only if nothing refers to them.
- **The revenue control accounts and the ledger account each is kept in:**
  - Cash Control
  - Shared Revenue – Receipts
  - Shared Revenue – Refunds
  - Inter-settlement with local budgets (`GOV:`)
  - Regional revenues in the TSA
  - Incorrect Receipts
  - TSA Control
- **Sharing rates:** the dated `REVENUE_SHARING` rule per code (default 0%).
- **Plans:** annual and monthly, central and per governorate.
  - Spread evenly over the months unless months are given.
  - A revision keeps the months already past and spreads the change over the rest.
  - Every version is kept.
  - Plans can be imported from a file.

## Collections, one way of posting
| Source | How it arrives | Posting |
|---|---|---|
| Official receipts | issued in the system | shared at issue |
| Bank payment orders | file from the bank (DIRECT) or the payment system API (PAYMENT_SYSTEM) | Dr Cash Control, Cr Shared Revenue – Receipts; wrong recipient account → Incorrect Receipts |
| Collector statements | entered line by line (collector, code, date checked) | Dr Cash Control, Cr Shared Revenue – Receipts |
| Foreign currency | Central Bank advice, converted at the day's rate | Dr Regional revenues in TSA, Cr Shared Revenue – Receipts |

**Bank files are refused whole when:**
- the control totals do not match;
- a line is invalid;
- an order was already imported;
- the same file was imported before.

A file is posted **once**. Unknown codes go to Unclassified receipts, which are listed by
tax office for referral.

## Daily sharing
- **The sharing run** splits everything collected up to a date: central revenue (`REV:`)
  and each governorate's share (`GOV:<gov>:<code>`), at the dated rate.
- **Refunds** are deducted the same way, from Shared Revenue – Refunds.
- **Waiting entries:**
  - unclassified receipts wait for their code;
  - codes shared by hand are split by Treasury HQ.

## Corrections and refunds
- **Reclassification:**
  - an unclassified receipt is simply classified;
  - anything already shared is reversed on the old code and added on the new one.
- **Transfers between tax offices** change the analysis only.
- **Refunds:**
  - requested by the revenue officer;
  - approved by Treasury HQ, never the requester;
  - never more than was paid.

## Taxpayers
- **TIN:** issued with a check digit, so a mistyped number is caught.
- **Assessments:** recorded per code and period.
- **The taxpayer's account** shows what was assessed, what was paid from every source that
  carried the TIN, and the overdue arrears.

## Reports and exports
33 reports, on screen and as CSV (`/api/revenue/reports`):
- classification and plans;
- reference lists;
- control accounts;
- progressive, daily and year-to-date analyses by code and by governorate;
- the sharing worksheet and local shares with refund deductions;
- plan against actual;
- reports by bank and by collector;
- the banking check;
- payment orders;
- incorrect and unclassified orders;
- the journal listing;
- refunds, reclassifications and office transfers;
- the receipts summary and detail;
- the daily export for the Central Treasury and tax offices.

**Year end:** a check lists what still keeps the year open.

## Not yet built
- Certificates and licences for administrative fees sent by e-mail or SMS. The printed
  receipt with its verification code exists; e-mail and SMS need the government gateways.
- Districts below governorates.
- Bank file formats agreed with each bank (the CSV layout above is ours).
- Automatic export to district treasuries.

# Fiscal reporting, the Transparency Portal and analytics – stage 8 (FP 7)

These are first versions, built on 23 December 2026. The reports read the books of record:
- **Revenue:** the revenue book, plus regional batches.
- **Payments:** the ledger's expenditure accounts, plus local ledgers.
- **Allocations:** warrants and sub-warrants.
- **Commitments, contracts and vendors:** their own registers.
- **Financing:** the ledger's loan accounts and the debt register.

In a demonstration, the year-to-date revenue book and payments are SAMPLE data, as if taken over from the legacy system at go-live (source `MIGRATED` / `migration`). So is last year's revenue.

Every report is shown on screen with headings, sub-totals and totals. Each section can be downloaded as CSV, Excel, Word, HTML, XML or JSON, or printed as a PDF/A hard copy. Ministry and spending-unit users see their own data only.

| FP | Report or function | Notes |
|---|---|---|
| 7.1.1 | Financial status of the budget at any date | Already standard (budget execution); the monthly expenditure summary adds the detail. |
| 7.1.2 | **Progressive revenue and expenditure by region**: year to date at the reporting date and at the preceding working day, and the day's totals; variance of central revenue less central expenditure. | Working days come from rule `FISCAL_CALENDAR` (weekend, holidays). |
| 7.1.3 | **Watch list**: classifications or categories (REV:/EXP:) that Treasury HQ adds and removes (audited); year to date, preceding working day, the day. | |
| 7.1.4 | **Receipts deposited directly into the TSA**: medium and long-term loans and short-term loans (by the instrument's term), plus grants. | From the debt register. |
| 7.1.5 | **Availability of financial resources**: <br>• TSA balance at the start of the year and at the date (TSA accounts and the regions' cash control accounts) <br>• unspent warrants and Treasury warrants (year to date, this month before the date, the day) <br>• free resources = TSA − unspent warrants <br>• daily averages of central tax revenue and of all central revenue over the present five working days, and the forecast for the rest of the month (average × remaining working days) <br>• the Treasury Committee's forecast and the cash-plan expenditure for the month | |
| 7.1.6 | **Five working days**: the four sections above over the last five working days. | |
| 7.1.7 | **Monthly expenditure summary**, grouped by spending unit, function, programme (and sub-programme where the chart defines one) and economic classification. Columns: <br>• plan, financial plan to date (apportionment), Treasury warrants <br>• authorised to date and in the month, recovered, offset, total allocation <br>• payments to date and in the month <br>• outstanding commitments, unspent limits | |
| 7.1.8 | **Monthly summary of state revenues**: plan central / local / total (local share by rule `REVENUE_SHARING`), revised plan to date, month and year to date central / local / total, variance. | |
| 7.1.9 | **Monthly revenue summary**: annual amount, approved plan (first version), revised plan (current version), plan to date; collections, refunds and net for the month and to date; variance. | |
| 7.1.10 | **Comparison with the previous year**: net revenue of a month against the same month of last year, for the central budget, local budgets or the state. Changed classifications are paired through the code maps (`code_maps`, segment REVENUE; since stage 9 with split shares), maintained on screen. | |
| 7.1.11 | **Statement of government financial operations** from the ledger: revenue by category, expense by GFSM economic category, net acquisition of non-financial assets, overall balance, financing. A check shows that balance plus financing is zero. | Balances brought over from the legacy system are not flows. |
| 7.1.12 | Not built. | The requirement text is blank in the issued document. |
| 7.1.13 | **Financing**: <br>• domestic borrowing: Central Bank, bonds and securities, other banks, other <br>• foreign borrowing: international financial institutions, international development organisations, foreign states, foreign commercial banks, other <br>• repayment of state debts, net lending, amounts held for governorates and deposits <br>• change in the TSA (month; year to date from the start-of-year balance) and in other cash accounts | Lender categories come from rule `FINANCING_SCHEME`: by lender code, otherwise by lender kind and residency. |
| 7.1.14 | **Functional analysis**: budget, commitments, outstanding commitments and payments by COFOG division and group, with sub-totals. | |
| 7.2.2 | **Warrant listings**: Treasury warrants, sub-warrants and sub-sub-warrants, as the year's list or one warrant with its lines. | |
| 7.2.4 | **Monthly funds movement** for a spending unit: allocations by type before the month, in the month and to date; commitments likewise; and the commitment summary. | |
| 7.2.5 | **Periodic commitment summary** for a spending unit and a period: allocation to date, commitments in the period, balance; allocation by sub-warrant. | |
| 7.2.7 | **Outstanding commitments summary**: by classification, with sub-totals by programme and institution, and the total for the region (choose a governorate). | |
| 7.2.8 | **Outstanding accounts payable summary** for a spending unit: planned commitments (requisitions awaiting funds and commitments awaiting visa), accepted, outstanding. | |
| 7.2.9 | **Funds position**: authorised, recovered, offset, allocation, commitments, balance, by line. | |
| 7.2.10 / 7.2.11 | **Distribution of a sub-warrant / a Treasury warrant**: its lines, what was passed on to the next tier, and the balance. | |
| 7.2.14 / 7.2.15 | **Vendor listing** (name, address, tax and registration numbers, mobile, IBAN) and **vendor business history** (commitments, contracts, invoices, payments) for a range of vendor numbers. | |
| 7.2.17 | **Contracted expenses requiring funds**: "yearly" contracts by budget organisation in registration order, with total value, paid, this year's share, reserved, funds still required and later years. | |
| 7.2.18 | **Summary of contract execution** by spending unit. | |
| 7.2.19 | **Available balance of the financial plan** for a spending unit: free balance of the plan and of the allocation by line; contracts reserved; sub-warrants issued. | |
| 7.3.1 / 7.3.2 | **Transparency Portal**, open to everyone without an account: <br>• open data (budget, revenue, payments) by any BC-CoA segment, for any year, downloadable as CSV, XML and JSON (aggregates only) <br>• a governorate map <br>• the results indicators (M&E) <br>• an IATI 2.03 activity file of externally financed loans and grants with their incoming funds <br>• the citizen helpdesk (already built) | The map is a schematic tile map; an outline map with boundaries needs official boundary data. The IATI file still has to be checked against the IATI validator and registered with IATI, together with the MoF. |
| 7.3.3 | **Analytics with slicers** for 12 modules (budget, revenue, expenditure, commitments, procurement, contracts, payroll, staff, pensions, debt and aid, fixed assets, cash plans). Choose a dataset, one or two dimensions and a figure; filter with slicers. Shown as a chart and a table, with downloads. Scoped to the user's ministry or unit. | |

## Sub-warrants analysed by type

The reports analyse funds by type of sub-warrant:
- **Authorized** – an issue.
- **Recovered** – a withdrawal.
- **Offset** – a move of funds between classifications of the same recipient in one approval. Its lines are signed and net to zero: a negative line is checked like a withdrawal and a positive one like an issue. Offset is a new sub-warrant type in this stage.

In ministries that release in two tiers, the Treasury warrant is the authorisation.

## Shown in

- `apps/api/test/fmis-fiscal-stage8.test.ts`
- `scripts/e2e-fmis-fiscal-stage8.mjs`, which runs in Arabic, English and French

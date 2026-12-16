# ZenithCore FMIS – GFS 2014 reporting and the three-year budget (MTEF)

## GFS 2014 and COFOG

Ministries keep budgeting and spending in the **national chart**: the budget lines' economic and functional codes, and the revenue codes. A **classification bridge** maps each national code to:

- the IMF **GFSM 2014** economic classification:
  - revenue (1: taxes 11, social contributions 12, grants 13, other revenue 14)
  - expense (2: compensation of employees 21, use of goods and services 22, interest 24, subsidies 25, grants 26, social benefits 27, other expense 28)
  - transactions in nonfinancial assets (31: fixed assets 311 and the levels below them, inventories 312, valuables 313, nonproduced assets 314)
- the UN **COFOG**: 10 divisions and their groups, written 07.3, which GFSM codes as 7073.

The reference lists are built into the system in Arabic, English and French (`apps/api/src/modules/gfs/gfs-codes.ts`).

### The bridge (*GFS reports → Classification bridge*)

- **Coverage.** It lists every national code in use (budget lines, budget proposals, forward estimates, revenue codes), what each is reported as, and since when.
- **Changes.** The Budget Directorate or an administrator can change a mapping. Each change has an effective date and a reason and is written to the audit trail. Earlier years keep the mapping they had.
- **Functional codes.** Codes that already follow COFOG classes, as Syria's do (0731 = class 07.3.1, hospital services), are read automatically. An explicit mapping overrides that.
- **Unmapped codes are refused.** A budget proposal using an economic or functional code the bridge cannot classify is refused line by line. The reports also show any unmapped amounts separately, so none are silently dropped.

The Syria pack's bridge is a **sample** to confirm with the Ministry, and with the IMF where it supports the country's fiscal reporting:

- 2111 → 2111
- 22xx → 22
- 3112 → 3111
- 3121, 3131, 3141 → 3112
- 1101 → 1151
- 1201 → 111
- 1401 → 1422

### Reports (*GFS reports*: budget, treasury, accounting and audit roles; each exports to CSV)

- **Statement of sources and uses of cash** (GFSM 2014, cash basis):
  - receipts and payments from operating activities, with the net cash inflow
  - net investment in nonfinancial assets
  - the cash surplus or deficit
  - for each line: budget, actual and execution rate
  
  The revenue budget is the total in the approved three-year fiscal framework for the year.
- **Economic classification:** revenue, expense and investment at every GFS level.
- **Functions of government:** outlays (expense plus net investment) by COFOG division and group.
- **Function × economic type:** budget or actual.

**Basis and coverage.** The reports cover budgetary central government on a cash basis. Actuals come from the general ledger: payments settled with the Central Bank, and revenue received (the central share). Budgets are the year's revised allotments in Syrian pounds.

**Not yet covered.** Financing transactions (32, 33) are not recorded yet. Accrual-basis statements (statement of operations) and extra-budgetary units would come with the accrual and consolidation work, and are not claimed here.

## The three-year budget (MTEF)

A budget call can cover **three years**: the budget year and the two outer years.

1. **Three-year call.** The Budget Directorate issues the call with a ceiling for each ministry in each of the three years.
2. **Fiscal framework.** For each year the Budget Directorate sets:
   - revenue
   - the expenditure ceiling
   - optionally nominal GDP, inflation and the exchange rate
   
   The screen shows the balance, its share of GDP, and how much of the ceiling is not yet allocated to ministries. The framework is **approved** with a reference (for example a Council of Ministers decision) and signed electronically. Approval is refused if, in any year, the ministries' ceilings add up to more than the expenditure ceiling. Ministries can draft before approval but cannot submit until it is approved.
3. **Proposals.** Ministries propose every line for all three years and see their headroom for each year. A year above its ceiling cannot be submitted.
4. **Review.** The Budget Directorate can change any year's amount. A change needs a reason, and the signed approval covers the outer-year totals too.
5. **Enactment.** The first year is appropriated as budget lines, as before, under release control. The outer years are kept as **forward estimates**.
6. **Next year's round.** Ministries can **start from the forward estimates**: this year from last round's year-2 estimate, the next year from its year-3 estimate. The three-year report shows each ministry's **change against the earlier estimate**, which is the discipline an MTEF exists to make visible.

The **three-year report** (*Budget preparation → Three-year report*) shows:
- the framework
- each ministry's ceiling, proposal or approval for each year, and the change against the earlier estimate
- the same figures by GFS economic type and by COFOG division

One-year calls still work exactly as before.

## Checks

- **`apps/api/test/gfs-mtef.test.ts`:**
  - the reference lists, and the bridge (validation, permissions, audit)
  - the reports adding up from the ledger
  - the whole three-year round: framework refused while the ceilings exceed it, then approved and signed; outer-year ceilings enforced; unmapped codes refused; approval per year with reasons; forward estimates; the next round prefilled; the change against the estimate
- **`scripts/e2e-grp-mtef.mjs`:** the same round in the browser, in Arabic, English and French, plus the GFS reports and a bridge change.

## To confirm with the Ministry

- The bridge for every national code, once the chart of accounts is known from the RFP.
- The budget calendar and who approves the framework.
- Whether the outer years are indicative or binding ceilings. The system enforces them as ceilings during the round.
- Programme-based presentation (the programme code is on every line).

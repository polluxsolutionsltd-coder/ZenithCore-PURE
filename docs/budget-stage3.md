# Budget preparation and funds release – stage 3 (FP 1)

These are first versions, built on 22 December 2026. Values marked SAMPLE (codes' descriptions,
planning elements, KPIs, mission statements, the Ministry of Education's three tiers) are for the
demonstration. They are to be replaced with the Ministry of Finance's figures.

| FP | What is built | Where |
|---|---|---|
| 1.1.5 | A register of classification codes for each segment (fund, economic, functional, programme), with descriptions in three languages. Descriptions can be changed, and the old and new text stay in the audit trail. A code can be deactivated. It can be deleted only when nothing refers to it: no budget line of any year (so no warrant, sub-warrant, commitment or payment), no request, version or estimate. Otherwise the refusal says where the code is used. Budget requests must use active codes. | `budget/codes.service.ts`, *Budget management → Classification codes* |
| 1.2.1 | Planning dimensions: NDP pillars, MTSS themes, programmes (the programme segment), projects, components and activities, each under the level above. Programmes have KPIs with yearly targets and actuals. Request lines can name the activity they finance (it must sit under their programme). The three-year budget can then be read up the tree, from activity to pillar. | `budget/plan.service.ts`, *Planning and KPIs* |
| 1.4.1 / 1.4.3 | Any number of budget versions per call: draft, executive, negotiated, parliamentary, final or another scenario. A version is taken from the requests or copied from another version. While open, each change is made with a reason, which is kept. A version can then be frozen (parliamentary and final versions need the law reference) and compared line by line with another. The budget is enacted from the frozen parliamentary or final version. | `budgetprep/versions.service.ts`, *Budget versions* |
| 1.4.1 | Monthly apportionment of each line. By default it is one twelfth a month, with the cents left over going to December. The ministry can set its own figures, which must add up to the allotment, and they follow later changes to the allotment. | `budget/apportion.service.ts`, *Monthly apportionment* |
| 1.4.2 | **Redistribution:** a ministry moves allotment between its units within one classification, and the classification total cannot change; the Budget Directorate approves. **Supplementary budget:** the Directorate records the law's changes with its reference, and a second officer approves. Nothing can be taken beyond what is free on a line. | *Revisions* |
| 1.5.1 / 1.5.2 / 1.5.4 | Funds are released in three tiers (see below), with a withdrawal possible at every tier. The funds control register shows each line and classification: appropriation, warrants, sub-warrants, money passed to agencies, commitments, requests, payments and what is available. | `budget/funds.service.ts`, `releases/releases.service.ts`, *Sub-warrants*, *Funds control register* |
| 1.5.5 | Sub-warrants are prepared for a month (see below) and issued one per unit, with lines in programme and economic order. They can be printed one by one or together. | *Prepare sub-warrants* |
| 1.6.2 | The Budget Book (described below), printed as PDF/A-1b with a verification code. | `budget/book.ts`, *Budget Book* |

## Three tiers of release (FP 1.5.1)

1. **Treasury warrant.** The Treasury warrants funds to a ministry.
2. **Sub-warrant.** The ministry passes funds on to its units, within what is warranted for each classification. One person prepares the sub-warrant and another approves it; the approval is signed.
3. **Sub-sub-warrant.** A unit allocates part of its funds to a subordinate agency. Spending in the agency's name draws on that allocation, and the unit's own spending cannot touch it.

Each ministry works in two tiers or three, set by a dated rule (`FUNDS_RELEASE_TIERS`). With two tiers, the Treasury warrant goes straight to the unit, as before.

## Preparing sub-warrants for a month (FP 1.5.5)

1. **Funds requirement.** The system starts from the unit's expenditure forecast. Where there is none, it uses the monthly apportionment.
2. **Session adjustments.** The user can change the requirement by a percentage or an amount. An adjustment can target a fund, a programme, an economic code (or its first digits) or a unit. Each adjustment can be reversed.
3. **Check.** The adjusted requirement is checked against what is open under the Treasury warrant for each classification.

## The Budget Book (FP 1.6.2)

The book opens with summary tables by ministry, economic chapter, function and programme. Then each ministry or agency gets its own page with:

- its mission statement;
- its programmes and their objectives;
- the planned activities and their budget;
- expected outputs (KPI targets) and the previous year's actuals;
- spending against the budget.

It can be printed from a year's budget, or from a version before enactment.

## Limits and what remains

- **Agencies:** they have no accounts of their own here. The unit records commitments and requests in the agency's name, citing its sub-sub-warrant.
- **Supplementary budgets:** these are recorded from the law once it is passed. Preparing the supplementary budget itself (a call, requests and review) uses the same budget-call flow.
- **Budget Book content:** the Ministry needs to supply the layout and the narrative text: the minister's foreword, the macro-fiscal chapter and the annexes.

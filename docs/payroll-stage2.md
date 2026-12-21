# Payroll – stage 2 (first version)

Completes GRP 8 payroll on top of the payroll engine. Demonstration data (centres, ceilings, the
compensation model, rates, simulations) is **SAMPLE** data.

## Runs

- **Run number** (FP 8.10.1, 8.12.1): run 1 is the month's regular run. More runs in a month need
  the calendar to allow them (`runs_allowed`, changed by MoF HR with a reason). A later run pays only
  the staff not yet paid that month. Run *n* can only be started once runs 1…*n−1* are approved.
- **Scope**: the whole ministry, some of its spending units, or chosen employees.
- **Pro-rating** (FP 8.19.15): the basic salary and fixed amounts are paid for the days worked when an
  employee joins, leaves or reaches the end of a contract in the month. Percentages follow the
  pro-rated pay. Loan recoveries and one-off variations are not pro-rated. A contract that ended
  before the month is not paid (`CONTRACT_ENDED`).
- **Contract-end alerts**: a contract that ends before the pay date after the next run is raised once
  to the ministry's HR and to MoF HR (checked every six hours and on screen).

## Consistency check (FP 8.17.1)

The check runs before every run. It can also be run on demand and printed. It checks:

- budget classifications exist in the budget;
- each line charged has an approved release (sub-warrant) for the quarter;
- deduction and contribution payees have valid accounts;
- pay is within the grade's range;
- the pay elements used are active;
- each employee's organisation and location codes are valid;
- the disbursement centre is valid for staff paid in cash.

A missing income-tax rule, an element with no rate in force or an invalid payee account **stops the
run**. Other findings are warnings, and the employees concerned are left out with the reason.

## Changes since the last run (FP 8.11.1)

Every change that affects pay since the ministry's last approved run is listed on screen, in CSV and
printed. Each entry shows when it was made, by whom, and whether it is at reference level or for an
employee.

## Variations for a group (FP 8.9.1)

One variation can cover a group: a spending unit, grades, categories, jobs or a list of employees. It
is either the same amount for each or a percentage of basic. The ministry approves it in one
decision, never the person who entered it.

## Reports

| Report | Requirement |
|---|---|
| Pay and allowances by pay period, per institution, on screen and CSV | FP 8.21.9 |
| Deductions by pay period, on screen and CSV | FP 8.21.10 |
| Disbursement centres (codes, names, addresses, treasury office, paymaster) | FP 8.21.14 |
| Cost codes (budget lines, releases, institution name and address) | FP 8.21.15 |
| Month-on-month variance of each run | FP 8.21.17 |
| Printed payroll register by institution and cost code, with sub-totals and employer contributions | FP 8.21.1 |
| Printed rejection report | FP 8.16.4 |
| Printed statement of earnings with addresses and taxpayer number | FP 8.21.7 |
| Printed pay sheet, with an asterisk for staff paid from chargeable services accounts | FP 8.21.6 |

Every printed report carries a verification code and is logged.

## Reference data (FP 8.4.1)

One screen shows:

- position controls with manpower ceilings;
- jobs and employee status codes;
- pay elements with tax indicators and beneficiaries;
- payment methods (01 bank, 02 mobile money, 03 cash);
- institutions with addresses;
- disbursement centres and treasury offices;
- leave codes;
- the payroll calendar and pay scales.

Positions can be reclassified (job, unit, category, grade, designation) and vacant positions abolished
(FP 8.6.1). A new position is refused once the ministry's manpower ceiling for the year is reached.

## Wage bill, models, simulations, increases (FP 8.20.11–16)

- **Wage-bill analysis** of approved runs by ministry, month, category, employment type, grade, job,
  gender or unit.
- **Compensation models** assemble pay elements and assign them to the employees chosen.
- **Simulations** run the payroll engine over today's staff under assumptions:
  - a global increase;
  - more or fewer staff in a category;
  - a change in average pay;
  - an element added, removed or changed.

  Simulations can be saved and compared side by side.
- **Salary increase sessions** go through a workflow with a deadline for each step:
  1. MoF HR submits the session.
  2. The Budget Directorate costs it (note required).
  3. Treasury HQ approves it (signed, not by the preparer).
  4. MoF HR applies it from the effective month.

  When applied, salaries (and the pay scales if asked) rise, and each change is kept on the staff
  record.

## Tests and rehearsal

- `apps/api/test/grp-payroll-stage2.test.ts`
- `scripts/e2e-grp-payroll-stage2.mjs`

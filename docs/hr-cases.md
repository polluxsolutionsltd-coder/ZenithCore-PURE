# HR – separations and staff movements (first version)

Stage 3 of the HR build. It covers separations, staff movements, and their documents and deadlines.
The demonstration rules (separation rights, deadlines) are **SAMPLE** values to confirm with the
Basic Law of State Employees.

## Cases and their workflow (FP 8.19.14)

Every separation or movement is an HR case:

1. **Submitted** by HR (the ministry's HR or MoF HR).
2. **Reviewed** by MoF HR. The reviewer must be a different person from the preparer; the demo has
   `hr.mof` and `hr.head`.
3. **Approved and signed** by the ministry (`MINISTRY_APPROVER`). The case then takes effect.

A case can be rejected with a reason by the reviewer or the approver, or withdrawn by its preparer.
The days allowed for review and for approval come from the dated `HR_CASE_DEADLINES` rule. The
deadline of each step is shown, a step done late is marked, and an overdue step is raised once to
whoever is expected to act.

## Separations (FP 8.19.3–12)

The kinds are retirement, resignation, death, disability, end of contract and dismissal. On approval:

- pay stops at the date of leaving, and the last month is pro-rated;
- the post is freed;
- the employee's **rights** are calculated and paid with the last pay as approved variations:
  - a separation premium of a number of months' pay per year of service, set for each kind, up to a
    maximum (`SEPARATION` rule);
  - an indemnity for annual leave not taken.

A **cancellation of termination** reinstates the employee, returns them to their post if it is
still vacant, and withdraws any rights not yet paid.

A **correction** fixes a clerical error in the staff record, or the date of an approved act. It
goes through the same workflow, and each old and new value is kept with the case reference
(FP 8.22.20).

## Movements (FP 8.24)

| Case | Effect on approval |
|---|---|
| Lay-off / end of lay-off | status `LAID_OFF` (not paid) / back to `ACTIVE` |
| Availability, extension, end | status `AVAILABILITY` (not paid) with an end date; an extension must end later; the return may be to a new post |
| Secondment to a parastatal / end | status `SECONDED` (paid by the host body) / reintegration, possibly to a new post |
| Assignment | the employee moves to a vacant, funded post of the same ministry |

Payroll leaves out staff whose status is not paid (`STATUS_NOT_PAID`).

## Documents (Arabic, English, French; each print logged with a verification code)

- **Certificates** (resignation, end of contract, lay-off, availability extension and end, secondment
  and its end, assignment): issued only once the case is approved.
- **Orders**, and the **decree** for an assignment: printed marked *DRAFT* until the case is
  approved and signed.
- **Provisional retirement statement:** staff reaching the retirement age in the next year, by
  ministry or unit (FP 8.19.1).
- **Six-month retirement notice letter** (FP 8.19.2). Notices that fall due are also raised to HR.
- **Service record attestation**, with the positions held (FP 8.19.13).

## Leavers (FP 8.19.16)

Leavers stay on line for the number of years in the `RETENTION` rule (three). After that they are
archived. Archived records are kept, and listed separately.

## Tests and rehearsal

- `apps/api/test/grp-hr-cases.test.ts`
- `scripts/e2e-grp-hr-cases.mjs`

# Civil service pensions (GRP 8, first version)

Rates in the demonstration data are **samples** until the pension law in force is confirmed.
They live in the dated `PENSION` rule, so a change in the law is a new rule from its date,
not a code change.

## Cases: three people, tied to the HR exit
1. **HR prepares** a retirement, disability or survivor case. The system calculates the case
   and keeps the calculation with it:
   - service from the hire date, plus any earlier service counted;
   - the reference salary: the average basic salary of the last approved payroll months;
   - the accrual rate, highest rate, disability floor, minimum pension and gratuity, all
     from the `PENSION` rule.
2. **The pension officer verifies** the case. This can never be the preparer.
3. **Treasury HQ authorises and signs** the case. This can be neither the preparer nor the
   verifier, and the employee's exit (HR exit action, with its kind: retirement,
   disability…) must already be approved.

Authorisation creates the pensioner and schedules the gratuity.

## Provisional pensions
- A provisional pension is paid at the rule's provisional share while the file is
  completed.
- **Finalising** sets the full amount from the next unpaid month. It also pays the
  difference for every month already paid as arrears, together with the gratuity.

## The monthly pension run
- **The pension officer calculates the run; Treasury HQ approves it**, never the preparer.
- **Funds** are checked on the pensions budget line (economic code from the rule).
  Approved runs reserve the line.
- **Proof of life is needed** within the rule's interval: the latest biometric match
  (verification or enrolment) or a paper life certificate. Overdue pensioners are left out
  and listed.
- **Lump sums** (gratuity, arrears) are paid with the run of their month.
- **Overpayments** are recovered by monthly deduction.
- **Approval posts the run:**
  - Dr pensions expenditure
  - Cr net pensions payable
  - Cr overpayments receivable (for recoveries)
- **Transfers** are prepared per bank or ShamCash wallet, plus cash pay sheets for
  paymasters. Treasury sends them to the Central Bank of Syria. Bank reconciliation matches
  them on the statement.

## Deaths, survivors, overpayments
- **A death** stops the pension after the month of death.
  - Anything paid for later months becomes an overpayment, posted as a receivable.
  - Unpaid lump sums are cancelled.
- **A survivor case** gives the rule's share of the deceased's pension.
- **Overpayments** are recovered by deduction or by refund, or written off by Treasury HQ
  with a reason (not by the person who raised it).

## Forecast and reports
- **The forecast** is an estimate for budget planning: current pensions, plus staff
  reaching 60 at their estimated pension, plus gratuities, year by year. No mortality,
  indexation or salary growth is assumed. The method is shown with the figures.
- **Reports** cover a range of months: payments by month, by kind and by channel, plus
  cases and overpayments.

## Not yet built
- Indexation of all pensions by decree.
- Pension contributions history from a separate pension fund system.
- Early retirement reductions.
- Several survivors sharing one pension.
- Pensioner self-service.
- A printed pension certificate and retirement order (FP 8.19.4, on the printed-forms
  engine).

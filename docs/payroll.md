# Payroll engine (GRP 6, first version)

What it does today, and what is still to come. Rates and elements in the demonstration
data are **samples** until the Ministry of Finance and the social insurance organisation
confirm them.

## Pay elements
- Earnings (allowances, bonuses), deductions (social insurance, union dues, salary-advance
  recovery, court orders …) and employer contributions.
- Calculation: fixed amount, % of basic salary, % of gross pay, % of pensionable pay, or an
  amount set per employee. Optional monthly cap.
- Each earning is taxable or not and pensionable or not. Deductions can be taken off taxable
  pay before income tax.
- Rates are dated: a new rate applies from the first day of a month. Earlier months keep
  their rate. A month that has already been paid cannot be re-rated.
- An element applies to all staff or only to those it is assigned to. An assignment has
  from/to months, its own amount or rate, and optionally a total to recover (salary
  advances stop once recovered).
- Only Ministry of Finance HR (or the administrator) changes elements and rates.

## Variations
One-off amounts for one employee and one month (arrears, overtime, fines). Entered by HR.
Approved by the employee's ministry, never by the person who entered them.

## The monthly run
1. Staff paid: active in the MoAD registry in the same ministry. Excluded: whole-month unpaid
   leave; no budget line; deductions above pay; no account to pay into.
2. Calculation order: basic → earnings → gross → pensionable pay → deductions → income tax
   (dated `INCOME_TAX` rule) on taxable pay → net → employer contributions.
3. Every earning and employer contribution is charged to a budget line: the employee's
   spending unit, the element's economic code (basic salaries: the `PAYROLL` rule) and the
   year.
4. Funds are checked line by line. Staff charged to a line that cannot pay them are left
   out (exclusion `INSUFFICIENT_FUNDS`) and listed in the rejection report. Everyone else
   is paid.
5. Treasury HQ approves; never the preparer. Funds are re-checked at approval.

## Approval
- **Reserves the budget lines.** Payroll counts in `line_reserved`, like commitments.
- **Posts journal `PRL-<period>-<ministry>`:**
  - Dr expenditure by line
  - Cr net salaries payable
  - Cr each deduction and contribution payable
  - Income tax withheld is moved straight to the revenue code in the `PAYROLL` rule.
- **Prepares the transfers:**
  - net pay per bank or wallet (ShamCash), with the list of credits as a file
  - cash for the paymasters, with a pay sheet by disbursement centre
  - deductions and employer contributions to their payees

Treasury sends each transfer to the Central Bank of Syria (ISO 20022 pacs.008; the CBS
sandbox in the demonstration). A resend first asks the bank for the status, so a transfer is
never paid twice. Settlement clears the amount owed against the TSA. Cash is confirmed when
the signed pay sheets come back.

## Reports
- **Run reports:**
  - payroll register
  - cost by budget line and element
  - rejection report (lines without funds)
  - exceptions (staff not paid, and why)
  - totals by element
- **Employee reports:** payslip element by element (screen and printed form), pay history,
  and the year's statement of earnings.
- All as CSV as well as on screen.

## Not yet built
- Pension payroll.
- Attendance-based pay.
- Payroll simulations.
- Retroactive recalculation of past months.
- Bank formats agreed with each Syrian bank (the file today is a plain CSV).
- Production SMS/e-mail payslips.

These are planned in the implementation phases (see the compliance matrix).

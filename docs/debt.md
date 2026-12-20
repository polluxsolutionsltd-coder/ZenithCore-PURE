# Debt and aid management (FMIS 6 and FP 5.3.1, first version)

The **lenders, agreements, rates, thresholds, strategy targets, ceilings and macro figures**
in the demonstration data are **samples**. The lenders are named "SAMPLE – …" and are not real
institutions.

## Roles and four eyes
| Step | Who |
|---|---|
| Record an agreement, its tranches, disbursements, bills, plans | Debt officer (Debt Management Department) |
| Validate an agreement, reverse a disbursement, verify a call on a guarantee | A **second** debt officer, never the one who recorded it |
| Authorise (sign) and send a payment to the Central Bank | Treasury HQ, never the preparer |
| Set borrowing ceilings; record or return budget proposals | Budget Directorate |
| Read everything | Accountant, Auditor, Administrator |

## The register (FP 6.1.1, 6.2.1, 6.3.1, 6.4.1, FP 5.3.1)
- **Kinds of agreement:**
  - budget loan;
  - on-lent loan;
  - guarantee;
  - grant;
  - loan given by the government;
  - government security.
- **Agreement fields:**
  - the borrower's unique number and the lender's number;
  - lender (legal name and particulars), borrower and beneficiary;
  - signing and effective dates;
  - amount and currency, the rate in pounds entered and the amount in pounds calculated;
  - purpose or project, and purpose by economic classification;
  - term (short, medium or long, from the DEBT rule when not given) and residency;
  - budget classifications for receipts, principal, interest and fees.
- **Tranches:**
  - identifier, currency, currency pool name and use;
  - disbursement period;
  - status and amount, each with the date it changed;
  - commitment, with additions and cancellations kept with their dates and reasons;
  - payment type (principal and interest, or interest only);
  - fees, each with its kind of calculation (flat, % of commitment, % a year on the undisbursed, % a year on the outstanding);
  - waivers and moratoria;
  - lender's purpose code, purpose, amount allocated, special account, description.
- **Terms of a tranche:**
  - fixed rate, rate of each disbursement, or variable (a dated reference rate plus a margin);
  - day count (30/360, ACT/360, ACT/365);
  - equal principal, annuity or bullet;
  - first repayment, number of instalments and frequency;
  - the on-lent margin.
- **Entered once, revised as needed:** the drawdown plan and the service schedule are versioned. A revision keeps every earlier one; billed, requested or paid amounts are never recalculated.
- **Import:**
  - from a spreadsheet (one line per tranche);
  - from the external debt management system, online or in a batch (`POST /api/v1/debt/instruments`, API key and Idempotency-Key). New agreements arrive as drafts to validate; agreements already received get a new plan or schedule revision.

## Disbursements (FP 6.1.2, 6.5.2)
- **Fields:**
  - date and disbursement currency;
  - amount forming principal, amount received;
  - the three exchange rates (tranche/disbursement, tranche/pool, pounds/tranche);
  - direct payment, special account, interest rate;
  - withdrawal application number and date, receiver, purpose;
  - record type (actual, or an opening balance).
- **Posting:**
  - a loan received: Dr TSA or special account, Cr `DEBT:<loan>`;
  - a grant received: Dr the account, Cr the grant revenue code. It also joins the revenue book as a debt receipt, not shared with governorates;
  - an on-lent disbursement paid directly to the end user: Dr `LOAN:` and Cr `DEBT:`, with no cash.
- **Not posted:**
  - a guarantee's disbursement: the beneficiary's loan is tracked, nothing is posted;
  - a budget loan paid by the lender straight to a supplier: kept in the register as a memorandum, with no ledger posting.
- **Checks:**
  - never more than the undisbursed amount, nor after the disbursement period;
  - a disbursement recorded in error is reversed by a second officer, posting included;
  - the credit on the Central Bank statement can be matched to the disbursement.

## Amounts due and payments (FP 6.1.3, 6.1.4, 6.5.2)
- **Obligations:**
  - calculated from the terms (`modules/debt/debt.engine.ts`) or entered by hand;
  - each one carries the period, due date, principal, interest, fees (each fee named), what was waived, the pool rate, the repayment currency and its rate;
  - the lender's actual bill (paper, or a billing file) is kept beside the calculation, and the difference is reported.
- **Paying debt service:**
  1. The DMD prepares the payment request. Funds are checked and reserved on the principal, interest and fees lines.
  2. Treasury HQ authorises and signs it, then sends it to the Central Bank as a pacs.008. A resend asks the bank first, so a payment is never made twice.
  3. Settlement posts: Dr `DEBT:` (principal), Dr EXP interest and fees on their budget lines, Cr the account.
  4. The payment is recorded against the obligation. One obligation can have several payments: paid, rescheduled (falls due again on a new date) or written off.
- **Arrears:** registered at a date, for government debt and for amounts owed to the government.
- **Bank reconciliation:** also matches debt payments on the statement.

## Guarantees (FP 6.3.1)
- **Tracked separately:**
  - guarantees are contingent liabilities, never in the debt stock;
  - the exposure is the guaranteed share of what the beneficiary owes.
- **A call on a guarantee:**
  1. One officer records it; a second verifies it.
  2. Treasury HQ pays it, charged to the calls budget line.
  3. The payment is recorded on the beneficiary's obligation, which liquidates the contingent liability.
  4. The beneficiary then owes the government (a receivable).
- **Fee:** the guarantee fee is calculated on the guaranteed outstanding.
- **Closure:** a guarantee is closed with a date and a note.

## Loans given by the government (FP 6.4.1, 6.5.2)
- **Disbursement:** through the Treasury (payment request, authorisation, Central Bank). On settlement it is registered in the loanee's account: Dr `LOAN:`, budget line for loans to enterprises.
- **Invoices:** issued on the repayment dates and registered as receivables.
- **Repayment advices received through the bank:**
  - posted to the loan account: principal to `LOAN:`, interest and fees to the interest revenue code;
  - can be matched to the credit on the bank statement.
- **Reconciliation report:** what was invoiced, repaid in the register, and received in the ledger.

## Aid (FP 6.2.1, 6.5.2)
- **Grants:** registered like loans, with tranches.
- **Aid outside the Treasury:** aid in kind or paid directly by donors is kept as memorandum items.
- **Status of aid:**
  - committed, disbursed and undisbursed;
  - the budget lines the aid finances, with what was allotted and spent on them.
- **Assets:** the value reported by the beneficiary is compared with the assets capitalised from payments on those lines.
- **Forecasts:** annual forecasts of aid inflows and of on-lending.

## Interface with the accounts (FP 6.5.1, 6.5.2)
- **Receivables:** the drawdown plans are transferred to the receivables; each is settled when the disbursement arrives.
- **Special accounts:** sub-accounts of the TSA, with their movements from the ledger.
- **Financing in the GFS cash statement:**
  - net acquisition of financial assets (`LOAN:`);
  - net incurrence of liabilities (`DEBT:`), domestic and foreign.
- **Budget execution statement:** includes principal repayments and loans given charged to budget lines.
- **Outbound:** the external debt management system reads back the disbursements and payments (`GET /api/v1/debt/transactions`).

## Reports and analysis (FP 6.6.1, 6.3.1)
31 reports, on screen and as CSV:
- **The register:**
  - comprehensive agreement information;
  - stock by currency, lender, type of lender, kind, term, interest type or residency;
  - disbursements, payments due and payments made;
  - transaction details;
  - lenders' bills against the calculation;
  - schedule revisions.
- **Service and forecasts:**
  - debt service by year;
  - short-term (12 months) and long-term forecasts;
  - cash management by month for the fiscal year (FP 5.3.1).
- **Ceilings, sustainability and risk:**
  - borrowing ceilings and their use;
  - balance of payments tables;
  - concessionality (present value and grant element);
  - debt indicators and ratios against thresholds;
  - debt sustainability projection;
  - borrowing strategy against targets;
  - reserves and exchange risk;
  - summary of external debt.
- **Aid, guarantees and lending:**
  - status of aid, consolidated aid, aid and on-lending forecasts;
  - guarantees and the forecast of calls;
  - arrears;
  - receivables;
  - loans given reconciliation;
  - assets acquired with aid.

**Analysis:**
- the impact of new borrowing;
- sensitivity to interest and exchange rates;
- ad-hoc queries on four datasets, using listed fields only.

**Budget proposals:** next year's forecasts are sent to the Budget Directorate, which records each one in the budget (possibly at another amount, with a reason) or returns it.

## Not yet built, or simplified
- **Currency pools:** the pool name, flag and rates are recorded; calculations are in the tranche currency, not in pool units.
- **Variable rates:** the rate is fixed at the start of each period; there are no caps or floors.
- **Budget proposals:** they are recorded and decided in the debt screen. They are not yet written automatically into a budget-preparation submission.
- **Loan proceeds:** they are in the ledger and the disbursement register, but not in the revenue book (grants are).
- **Direct payments on budget loans:** register only (memorandum), no ledger posting.
- **File formats:**
  - the DMFAS and Central Bank debt system interfaces use our JSON format;
  - lenders' billing files use our CSV layout.
  These have to be agreed with the Ministry, the Central Bank and the lenders.
- **Analysis methods:**
  - the sustainability projection uses the register and the macro figures entered. It is not the IMF/World Bank DSA framework;
  - the balance of payments and reserves reports are summaries.
- **Cash management:** FP 5.3.2–5.3.6 (bank account control data, daily banking updates, cash year-end rollover) are not part of this module.

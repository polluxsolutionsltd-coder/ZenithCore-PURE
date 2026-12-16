# ZenithCore GRP – Contract management (first version)

A contract follows the commitment that funds it, from award to closure. Each step is checked before it can happen, signed where it is a decision, and recorded in the audit trail.

## Who does what

| Role | What they do |
|---|---|
| Procurement officer (ministry) | Registers the contract on an awarded commitment; records and releases guarantees; proposes variations; closes the contract and rates the supplier |
| Spending unit | Accepts each milestone (signed acceptance certificate); raises the payment requests: advance, milestones, retention release |
| Ministry approver | Approves or rejects variations (signed, never their own proposal); terminates a contract (signed) |
| Financial Controller, Treasury, Budget Directorate, auditors | Read access; the controller is notified of every approved change in amount |

Payment requests raised from a contract follow the normal approval chain: ministry, Regional Treasury, Treasury HQ, then payment through the Central Bank. They are drawn on the commitment, so the controller's visa on the commitment covers them. A commitment under contract cannot be drawn on or closed directly; that is only done through its contract.

## Registering a contract

The contract is registered on an active commitment, normally the one raised by a procurement award, before anything has been drawn on it. It records:

- **Kind:** works, goods, services or consulting.
- **Dates:** signature, start and end.
- **Terms:**
  - advance, as a percentage of the contract value
  - retention kept back from each milestone payment, as a percentage
  - performance guarantee, as a percentage of the current value
  - defects liability period, in days
- **Schedule:** milestones with a due date and an amount. They must add up exactly to the commitment.

The maximum percentages, the variation limit and the guarantee warning period are set in the **CONTRACT_MANAGEMENT** rule:

| Setting | Sample value |
|---|---|
| Increases from variations (cumulative) | 15% |
| Advance | 20% |
| Retention | 10% |
| Performance guarantee | 10% |
| Guarantee warning | 30 days |

These are sample values, to confirm with the Ministry. For Bank-financed contracts, the World Bank's own rules on prior review and contract amendments apply.

## Guarantees

Performance, advance-payment and warranty guarantees are recorded with the issuing bank, number, amount and expiry date. An expired guarantee cannot be recorded.

A guarantee can only be released once nothing is left for it to cover:

| Guarantee | Can be released when |
|---|---|
| Advance | The advance has been fully recovered |
| Performance | Every milestone has been accepted |
| Warranty | The defects period is over, or the retention has been paid |

At closure, any guarantee still valid is released. At termination, the performance guarantee can be called.

## Payments and the checks behind them

| Payment | Checks |
|---|---|
| Advance | Advance terms on the contract, not yet paid; a valid advance guarantee covering it |
| Milestone | Milestone accepted (signed certificate); not already requested |
| Retention release | Retention held; every accepted milestone paid; defects period over, **or** a valid warranty guarantee covering the retention |
| All of them | Contract open; commitment active; supplier not suspended; when required, a valid performance guarantee covering the required share of the current value |

The contract page shows each check as passed or failed, and the system refuses a payment request when any of them fails.

A milestone payment is **gross − retention − advance recovery = net**:
- **Retention** is the contract's percentage of the milestone.
- **Advance recovery** is in proportion to the milestone's share of the contract value. The last milestone recovers whatever is left, so the advance is always fully recovered.

A rejected payment request no longer counts, and the milestone can be requested again.

## Variations

A variation changes the amount, the end date, or both:
- **Increase:** either adds a new milestone or raises a pending one.
- **Reduction:** lowers a pending milestone. If the milestone reaches zero, it is cancelled.

Rules:
- **Cumulative limit.** Increases are limited in total to the rule's percentage of the signed value. Beyond that, the variation is refused and the message explains that a new procurement, or the financier's prior review, is needed.
- **Funds.** An increase is reserved on the budget line straight away, so it needs funds available there.
- **Reductions.** A reduction cannot take the commitment below what has already been drawn.
- **Approval.** The ministry approves the variation with an electronic signature, and must not be the person who proposed it. The commitment, the schedule and the end date then change together.

## Completion, closure, termination

- **Completion:** the contract is **completed** when every milestone has been accepted or cancelled. The defects period runs from that date.
- **Closure:** done by the procurement officer, once every accepted milestone and the retention are paid and the advance is fully recovered.
  - The officer rates the supplier from 1 to 5 on quality, timeliness and compliance, with a comment.
  - The supplier register shows the average rating, and the contract page shows the supplier's earlier record.
  - The commitment is closed.
- **Termination:** done by the ministry, with a reason and an electronic signature.
  - No payment request may be in progress.
  - Pending milestones are cancelled. The performance guarantee can be called.
  - The undrawn commitment returns to the budget line.

## Alerts

The register and each contract flag:
- guarantees that will expire within the warning period, or have already expired
- milestones past their due date
- contracts past their end date

The server checks every six hours. Each alert is sent once a day to the ministry's procurement officers, and overdue milestones also go to the spending unit.

## Transparency

The public portal lists contract awards, with no bank details:
- ministry, title, supplier
- procurement method and number of bids
- signed and current value
- signature date and status

## Checks

- `apps/api/test/contracts.test.ts`:
  - registration rules
  - guarantees
  - the advance and the payment split
  - the variation limit and its signed approval
  - retention against a warranty
  - closure and rating
  - alerts and their once-a-day sending
  - signed termination
  - the public list
- `scripts/e2e-grp-contracts.mjs`: the same lifecycle in the browser, in English, Arabic and French.
- `scripts/e2e-a11y.mjs`: the contract screens and the public award list, checked against WCAG 2.1 A/AA.

## To confirm with the Ministry

- The limits in CONTRACT_MANAGEMENT. Whether an increase above the controller's visa threshold needs a new visa; today the controller is only notified.
- How price adjustment, liquidated damages for delay and interest on late payment are calculated. None of these is calculated yet.
- Whether acceptance needs a committee (several signatures) rather than one officer.
- The printed forms for acceptance certificates and variations. These are not yet among the printed forms.

# Biometric enrolment and proof of life (GRP 7, first version)

## Who does what
- **Enrolment stations** (third-party hardware) capture fingerprints, a face photograph and
  the identity document. They are supplied as part of the hardware lot.
- **The biometric identification system** (ABIS, third-party) stores the biometric templates.
  It compares every new person with everyone already enrolled.
- **ZenithCore** receives only the **results**, through the partner interface, and acts on
  them. It never receives or stores a fingerprint or a face image.

## Partner interface (`biometric.write` scope)
Calls carry an `x-api-key` header, an `Idempotency-Key` header and a correlation ID. Every
call is logged in the integration monitor.

### `POST /api/v1/biometrics/enrolments`
- Sends: station, employee, national ID, the ABIS reference, modalities, capture quality,
  time, and any other employee the person matched (with a score).
- Checks:
  - the station is registered and active;
  - the national ID is the one on the payroll record;
  - the quality is at least the rule's minimum.
- A re-enrolment replaces the earlier record.
- A match with another employee opens a **duplicate case**, and the enrolment is held.

### `POST /api/v1/biometrics/verifications`
A proof of life, or a payday check: matched or not matched.

## Duplicate cases
- Ministry of Finance HR investigates each case and records what was checked.
- **Cleared:** different people, for example twins or a false match. The enrolment becomes
  valid.
- **Confirmed:** the record is a duplicate or a ghost worker. It stays out of payroll until
  HR ends it, which the HR exit action does.
- An open case holds the pay of the person just enrolled from the next run onwards. A
  confirmed case holds it permanently.

## The `BIOMETRIC` rule (dated)
| Setting | Meaning |
|---|---|
| `requiredForPay` | From the rule's date, staff not enrolled are left out of payroll (`NO_BIOMETRIC`). |
| `proofOfLifeMonths` | When pay requires enrolment, the last match (enrolment or verification) must be no older than this; otherwise `PROOF_OF_LIFE_DUE`. |
| `minQuality` | Captures of lower quality are refused. |
| `allowManual` | Whether HR may record an enrolment by hand (no duplicate check; shown as manual). Off by default. |

The demonstration data uses a **sample** policy:
- this year: enrolment campaign, not yet a condition of pay;
- from next January: enrolment and a yearly proof of life are required.

Duplicate cases hold pay whatever the policy.

## Demonstration
**Payroll → Biometrics** shows:
- the overview;
- the duplicate cases, with one sample case: EMP-00012 matched EMP-00004;
- the latest results;
- the staff not yet enrolled;
- the stations.

In demo mode only, a **simulated station** sends results through the same partner
interface, with checks, idempotency, message log and audit trail. It is clearly labelled.
Nothing is captured: the presenter chooses what the identification system "found".

## Not yet built
- Payday attendance checks at paymaster offices for cash salaries.
- Pensioner proof of life (comes with the pensions module).
- Linking the HR exit action to a confirmed case automatically.
- Integration with a specific ABIS product. The interface is product-neutral and is mapped
  to the chosen product during implementation.

# HR – self-service portal, attendance and remote enrolment (first version)

Stage 5 of the HR build. The clockings, news, requests and accounts in the demonstration are
**SAMPLE** data. The attendance hours, tolerances, overtime rate and the advance and loan limits
are SAMPLE values in dated rules (`ATTENDANCE`, `STAFF_CREDIT`), to be confirmed with the civil
service regulations.

## The portal (FP 8.27.1–8.27.8, 8.25.8)

Every public employee can have an account (role `EMPLOYEE`) tied to their staff record. HR opens
accounts from the **Portal requests** tab of HR management, for one official or for all the staff
of a ministry. Each account gets a one-time password that is shown once, is handed over in a
sealed letter, and must be changed at first sign-in. Administrators cannot create such accounts
by hand. The portal is the same application on a computer and a phone (the layout adapts to the
screen). Officials see:

- **Home:** leave left, last net pay, requests in progress, biometric status, news, memos and events.
- **My record:** personal data and employment (position, unit, grade, line manager); skills,
  training, appraisals and career path; the history of changes to the record. The official can
  ask to change their contact and family data. Their line manager validates the change and HR
  applies it, keeping each old and new value with the request reference.
- **Leave:** balance by kind of leave and requests. An official's request goes to their line
  manager, who endorses or refuses it with a reason; the ministry then decides, as before. A
  manager can also file leave for a member of the team, and HR can still file it for anyone.
- **Exit authorisations** (a few hours, up to the rule's limit): the line manager authorises them,
  and the hours are not counted as lateness.
- **Pay:** payslips of approved runs, printed with a verification code. A table explains each line
  of the payslip, how it is calculated, and the income-tax bands in force.
- **Requests:**
  - administrative documents (work certificate, salary certificate, service record), issued by HR
    and printed by the official;
  - an advance on premium, paid with the next pay and recovered over the following months;
  - a loan, repaid by a monthly deduction within the rule's share of basic salary;
  - training on a course of the approved plan.
  The line manager endorses each one, then HR carries it out: it registers the official on the
  course, sets up the payroll elements, or issues the document. Every step is notified and audited.
- **Training and careers:** open courses with seats left, calls for applications, vacant posts in
  the ministry, and the next step of the official's career path with the conditions met.
- **Attendance:** the official's month day by day.
- **Biometric enrolment:** the official's status, and booking an appointment at a station.

A **line manager** (an official whom others report to) also has **My team**:

- who is in today;
- the team's schedule for the month (present, absent, leave, training, other position, weekend,
  holiday), with the lists of absences and lateness;
- the requests to endorse;
- the attendance sheet for offices without a terminal;
- the annual interview (recorded by the manager and validated by the ministry; the official adds
  their comment);
- the team's evaluations, its development possibilities and the vacant posts;
- memos to the team.

HR publishes news, memos and events, to everyone (MoF HR) or to a ministry.

## Attendance (FP 8.3.1–8.3.4)

- **Clockings** come from three sources:
  - the biometric terminals, through the partner API `POST /api/v1/attendance/clockings`
    (API key, Idempotency-Key, one reference per clocking);
  - a file from a terminal that is not connected, loaded by HR. The whole file is refused if a
    line is wrong;
  - the **attendance sheet** kept by the line manager or HR where there is no terminal. Each
    entry has a reason and keeps who made it.
- **Each working day** is one of:
  - present;
  - justified: approved leave, training on a course, an approved exit authorisation, or a status
    that is not active service, such as secondment, availability or lay-off;
  - an unjustified absence.

  Late arrival and early departure count beyond the grace minutes. Time after the end of the day,
  or on a weekend or holiday, is overtime.
- **The month:** HR computes it and checks it. Staff with no clocking at all are flagged and left
  out unless named. HR then validates it, and three amounts become approved payroll variations of
  the next month:
  - the deduction for unjustified absences (the daily rate of basic salary);
  - the deduction for lateness above the monthly tolerance;
  - overtime pay, at the rule's rate and within its monthly cap.

  The official is thus paid in proportion to attendance. A validated month cannot be changed by a
  sheet entry.
- **Coverage:** only the ministries listed in the `ATTENDANCE` rule are covered, those where
  terminals or sheets are in place. In the demonstration that is the Ministry of Health.

The terminals and the biometric matching are third-party products. ZenithCore receives their
results and never holds fingerprints.

## Remote enrolment (FP 8.2.1)

- An official books an enrolment appointment at a station from the portal, or HR books it for them.
  HR sets the time and the official is notified.
- When a hire is approved, the new recruit is booked automatically at the MoAD enrolment desk.
- An appointment closes by itself when the biometric system reports the enrolment.
- **Start-up validation:** MoF HR validates the enrolments collected at start-up before they are
  relied on. For each one it checks the identity on the record and in the MoAD registry, the
  capture quality, and that there is no open duplicate case. An open case blocks validation.

## Tests and rehearsal

- `apps/api/test/grp-hr-portal.test.ts`
- `scripts/e2e-grp-hr-portal.mjs` (the official on a phone in Arabic, the manager in English, HR in
  French, MoF HR in Arabic)

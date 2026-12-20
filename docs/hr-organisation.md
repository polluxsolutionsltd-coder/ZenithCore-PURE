# HR – organisation, jobs, skills, staff record and documents (first version)

Stage 1 of completing GRP 8 (HR management). It covers the organisation of the State, the job
catalogue and skills repository, the complete staff record, staff documents, the workforce
dashboard and forecast, and the employee and position listings.

Demonstration data (units, jobs, skills, personal data, the scanned document) is **SAMPLE** data.

## Who does what

| Role | Can |
|---|---|
| Ministry of Finance HR (`HR_OFFICER` in MOF) | keep the organisation structure, job families, jobs (job sheets, required skills, bridges) and skills; change positions (job, unit, category, funding, location) |
| A ministry's HR (`HR_OFFICER`) | read the structure; update its own staff records with a reason; record skills and experience; add, view and print documents |
| Ministry approver, auditor, admin | read; a ministry approver sees its own ministry only |

## Organisation (FP 8.1.2, 8.1.4)

`hr_units` holds a tree: INSTITUTION › AUTHORITY › MINISTRY › DIRECTORATE › DEPARTMENT › SECTION › UNIT.
A unit must be at a lower level than its parent and cannot sit under one of its own sub-units.
Each unit has a governorate, a location and an address, and whether it manages its own HR.
Positions belong to a unit and a job; a position can be **unfunded**, in which case it cannot be filled.

## Jobs and skills (FP 8.1.5–8.1.7, 8.4.1, 8.23.8–10)

- Job families and jobs with category (A–E), grade range, job sheet (mission, main activities,
  working conditions, qualifications) and a key-job flag.
- Required skills per job, each at a level 1–4; bridges between jobs with their condition.
- Skills repository (technical, managerial, behavioural, language, digital). Each employee's skills
  carry a level, a source (declared, assessment, training, appraisal) and a date.
- Staff can be searched by one or more skills at a minimum level.

## The staff record (FP 8.1.8–8.1.10, 8.7.1)

Personal data (gender, marital status, children, birth place, nationality, education,
qualification, address, governorate, phone, email, taxpayer and civil-service numbers),
employment type (tenured, non-tenured, contract, intern) and contract end, status code, line and
operational managers, date in the position, age and retirement date (from the effective-dated
`RETIREMENT` rule). Every change needs a reason of at least ten characters and is kept in
`hr_record_changes` with the old and new value, who and when. Positions held are kept in
`hr_position_occupancy`, maintained by approved hires, transfers and exits.

## Staff documents (FP 8.1.9, 8.20.4–5)

A document is either scanned JPEG pages kept in the database (at most 30 pages, 3 MB each, with a
SHA-256 of the content) or an address in an electronic document management system (`edm://`,
`http(s)://`). Viewing returns the pages with the viewer's name and time shown over them; printing
returns a PDF stamped at the top and bottom of every page with "Printed by <name> (<user>) on …
UTC" and a diagonal watermark. Each view and print is logged in `hr_document_access` and audited.

## Workforce and listings (FP 8.21.8, 8.21.16)

- Workforce: staff by category, employment type, age band, gender, education and ministry; average
  age; retirements by year for ten years; positions occupied, vacant and unfunded by ministry.
- Forecast over 3–15 years: for each job, funded positions, staff, retirements, staff to find, and
  the skill gaps among the remaining staff.
- Employee listing with chosen columns and criteria (ministry, unit, education, employment type,
  gender, grade, job, age range, salary range, employee-number range); CSV with `?format=csv`.
- Position listing with all position data and status (occupied, vacant, unfunded); CSV.

## API

See `docs/api/reference.md`, tag "Human resources": `/api/hr/units`, `/api/hr/job-families`,
`/api/hr/jobs`, `/api/hr/jobs/:code`, `/api/hr/job-bridges`, `/api/hr/skills`,
`/api/hr/skills/search`, `/api/hr/positions/:id`, `/api/hr/positions/:id/history`,
`/api/hr/status-codes`, `/api/hr/employees/:no/record`, `/api/hr/employees/:no/skills`,
`/api/hr/employees/:no/experiences`, `/api/hr/employees/:no/documents`, `/api/hr/documents/:id`,
`/api/hr/documents/:id/print`, `/api/hr/workforce`, `/api/hr/workforce/forecast`,
`/api/hr/reports/employees`, `/api/hr/reports/positions`.

## Tests and rehearsal

- `apps/api/test/grp-hr-org.test.ts`
- `scripts/e2e-grp-hr-org.mjs` (Ministry of Finance HR in English, Health HR in Arabic and French,
  the minister's office in English)

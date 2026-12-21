# HR – recruitment, careers and training (first version)

Stage 4 of the HR build. The recruitment plan, career path, appraisals, courses and successor in the
demonstration are **SAMPLE** data.

## Recruitment and integration (FP 8.22)

1. **Annual plan.** At the start of the year, each ministry's HR plans its recruitment by job and
   type of employment, and MoF HR approves the plan.
2. **Request.** The ministry asks to fill vacant, funded posts of one job. The system analyses the
   need: what the plan allows, what has already been asked, the monthly and annual cost, the staff
   in the job, and retirements due within a year. MoF HR approves or rejects the request (not its
   preparer). A request outside the approved plan needs a reason to be approved.
3. **Job offer.** The offer is linked to the job sheet (mission, activities, qualifications) and has
   its own title, description and requirements.
4. **Call for applications.** The offer is published with opening and closing dates. Candidates are
   registered, screened (eligible or not, with a reason), tested and interviewed.
5. **Ranking.** Closing the call ranks the eligible candidates by the weighted score (test 60%,
   interview 40% by default). As many candidates as there are posts are selected, and three more go
   on a reserve list. The **list of successful candidates** is printed.
6. **Hire.** A selected or reserve candidate is hired into one of the request's posts. The hire is an
   HR action that the ministry approves and signs; it opens the new employee's file with what the
   candidate declared. Staff are hired either as **tenured** (integration) or **non-tenured**
   (commitment).
7. **Documents.** The hire produces:
   - the integration or commitment order;
   - the integration certificate or employment certificate;
   - the draft decree;
   - the draft attestation.

   Orders and drafts are marked *DRAFT* until the hire is signed; certificates are issued once it is
   approved.
8. **Integration as tenured.** A non-tenured or contract employee can ask to become tenured. HR
   records the date of the request and opens an HR case; it goes through the case workflow (review,
   then signed approval) and produces a certificate and an order.

## Careers and appraisal (FP 8.23)

- **Career paths:** steps of jobs, each with the years required in the previous step, the minimum
  rating and the course required. Each employee's place on a path is recorded, with whether they
  have agreed to it.
- **Seniority:** years in the service, in the grade (since the last promotion) and in the post.
- **Appraisals:** half-yearly or yearly, scoring objectives and competencies from 1 to 5, with the
  potential, strengths and areas to improve. HR records them and the ministry validates them.
- **Advancement list:** staff with enough years in the grade and a high enough last rating, under
  the dated `ADVANCEMENT` rule.
- **Aptitude list:** high potentials, by the last rating and the skills assessed.
- **Mobility plan:** by ministry and year. Each item is a vacancy, a new post, a succession or a
  promotion, and can name the person and the course that prepares the move. The ministry approves
  the plan.
- **Succession plan:** every post of a key job, with its holder, when they retire, and the named
  successors with their readiness. Posts with no successor ready now are flagged.

## Training (FP 8.25.1–5)

- Ministries submit their training needs, with the skill, number of staff, priority and
  justification.
- MoF HR builds the annual plan of courses and links the needs each course answers. The plan is then
  approved.
- Staff are registered within the seats of a course.
- Attendance and the test result are recorded. A course is completed with 80% attendance and the
  pass mark, and completion records the course's skill on the staff record.
- Participants evaluate the course (1–5, with feedback).
- Each employee's training plan for the year is their list of registrations.

## Leave monitoring (FP 8.25.7)

Each employee's annual leave left, permissions left, sick leave used, whether they are on leave now
and when they come back, and requests pending. Two alerts are raised to HR, each only once:

- staff due back from leave within two days;
- from November, the number of staff in each ministry with a lot of annual leave still to take.

## Tests and rehearsal

- `apps/api/test/grp-hr-talent.test.ts`
- `scripts/e2e-grp-hr-talent.mjs`

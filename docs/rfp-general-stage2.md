# RFP general requirements – stage 2 (22 December 2026)

The RFP check of 21 December found requirements in Parts 2 and 3 of the issued document that the
functional tables do not list. This stage builds them. All are **first versions**; sample values are
marked as such and are to be confirmed with the Ministry.

| RFP | What is built | Where |
|---|---|---|
| 3.10.6 Leave | Leave types, entitlements by service and age, hourly leave, documents and limits per type, approval chain by length (line manager, assistant / deputy minister, minister) with time limits, overdue alerts, acting minister, paper record by HR | `hr.leave.ts`, migration 029, `grp-hr-leave.test.ts` |
| 3.10.2 Staff data groups | G1 career administration (central HR amends), G2 personal / education / contact (employer amends), G3 sovereign data (employer requests, central administration approves), G4 transfers between ministries (central HR prepares, central administration approves); informed parties notified | `hr.org.ts`, migration 030, *HR → Data groups* |
| 2.1.4 Find / replace | Ctrl+H in any text field (next, replace, replace all, match case); Ctrl+Shift+F or the header button to find on the screen | `components/FindReplace.tsx` |
| 2.1.5 Exports | Every list and report as CSV, Excel, Word, HTML, XML, JSON or PDF/A-1b; every printed form is PDF/A-1b | `lib/export.ts`, `lib/pdf/pdf.ts`, `exports.test.ts` |
| 2.1.7 User groups | The RFP's user groups; read-only roles for development partners (projects, debt, fiscal reports only), top government management and super users; CRUD access profiles by module | `users/groups.service.ts`, migration 031, *Users* |
| 2.17 Integration | OAuth 2.0 client credentials, mutual TLS through the proxy, key rotation with overlap, semantic versioning, Transparency Portal feed, interface catalogue | `integration-security.md` |
| 2.18 Offline | Encrypted (AES-256) offline copy purged at sign-out and after 72 h; queue synced on reconnection and every 15 min; offline flag in the audit trail; payments, commitments, payroll and master data refused offline; sync dashboard and exception queue; installable web app | `offline.ts`, `secureStore.ts`, migration 033 |
| 2.6.1 Scale | Already measured at 1.5 million employees and 2,000 virtual users; portal load still to add | `performance.md` |

PDF/A-1b conformance was checked during development with the pikepdf PDF/A-1b checker (rules from
the veraPDF validation profiles) on Arabic and English forms; the tests check the structural
requirements on every build. A full veraPDF run should be added to the acceptance tests.

Mobile device management, certificate pinning and root/jailbreak detection (2.18 / 3.10.8) belong to
native mobile clients and the hardware partner's device management; they are not in this version.

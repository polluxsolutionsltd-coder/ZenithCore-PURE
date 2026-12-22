# Commitments – stage 4 (FP 2)

These are first versions, built on 22 December 2026. The requisitions, suppliers' orders and freezes in the
rehearsal are SAMPLE data for the demonstration.

| FP | What is built | Where |
|---|---|---|
| 2.1.1 | Requisitions are the entry documents. **Purchase:** items with quantities and prices, where to deliver and by when. **Travel:** destination, dates, purpose, per diem and transport; the payee is the traveller, paid at the IBAN held on the payroll (a staff payee is added to the supplier register the first time). **General expense:** a supplier and an amount. Each is checked against the line's available funds (or the agency's sub-sub-warrant) and any freeze. | `commitments/requisitions.service.ts`, *Procurement and commitments → Requisitions* |
| 2.1.4 | A general expense the line cannot cover is kept as **Awaiting funds**. No funds are reserved, and the unit is notified. Purchase and travel requisitions without funds are refused with the amount available. | *Requisitions* |
| 2.1.5 | Committing a purchase reduces the available funds and generates a **local purchase order** with its own number (`LPO-year-number`). It prints as PDF/A with a verification code. The supplier register keeps each supplier's number and value of orders and the last order. | form `lpo` in `print/print.service.ts` |
| 2.1.6 | An advance to the supplier (up to 30%) set on the order is raised as a draft payment request on the commitment, for accounts payable to approve. Several payments can be drawn on one commitment. | *Requisitions → Raise the advance* |
| 2.2.1 / 2.2.2 | The list of requisitions awaiting funds shows, for each one, whether funds are there now or the line is frozen. The user selects one or several. A confirmation step lists them with the amount available. On confirmation each is committed, its status becomes **Funds committed** and the available funds go down. Any that still lack funds are reported one by one. | *Requisitions* |
| 2.3.1 | A requisition awaiting funds can be deleted with a reason (at least 10 characters). Its record stays, with status **Deleted** and who deleted it and why. | *Requisitions* |
| 2.4.1 / 2.4.2 | Before a commitment is deleted, the user sees it in full: reference, supplier, amount, line, description, status and its payment requests. The user must then confirm. Only a commitment with funds committed (active, or awaiting the visa) can be deleted, and its funds go back to the line. Deletion is refused, with the reason shown, when a payment request on it is registered or authorised, or when it is under a contract. | *Commitments → Delete* |
| 2.5.1 | The Treasury, the Budget Directorate or the ministry (for its own units) can freeze new commitments for a ministry. The freeze can be narrowed to a fund, a programme, an economic code (or its first digits), a spending unit or an agency, and it needs a reason. While active, it stops new commitments, requisitions and direct payment requests there. Existing commitments are not touched, and units are notified. A freeze is lifted with a reason, and the history is kept. | *Commitment freezes* |

## API

- `GET/POST /api/requisitions`
- `POST /api/requisitions/commit` with `{ ids }`
- `POST /api/requisitions/:id/delete`
- `POST /api/purchase-orders/:id/advance`
- `GET /api/commitments/:id/deletion`
- `POST /api/commitments/:id/delete` with `{ confirm: true, reason }`
- `GET/POST /api/commitment-freezes`
- `POST /api/commitment-freezes/:id/lift`

The full list is in `docs/api.md`.

## Shown in

- `apps/api/test/fmis-commitments-stage4.test.ts`
- `scripts/e2e-fmis-commitments-stage4.mjs`, which runs in English, Arabic and French

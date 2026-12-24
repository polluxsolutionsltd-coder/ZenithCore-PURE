# Stores and inventory – stage 11 (FP 10)

These are first versions, built on 24 December 2026. They replace the one-step receipts, issues and counts of GRP 4 with store documents that pass through the workflow the RFP sets out. Stock moves only when a document is finalised.

## Store documents and their workflow

| Document | Prefix | Submitted by | Reviewed by | Approved by | Finalised by | FP |
|---|---|---|---|---|---|---|
| Receipt | GRN | Store officer, once the delivery note is final | Reviewer (stores) | Approver (stores) | Head of administration | 10.1.3–10.1.6 |
| Store request | SRQ | Spending unit (officer) | Reviewer (stores) | Approver (stores) | Head of administration | 10.2.1–10.2.4 |
| Issue voucher | SIV | Store officer | Reviewer (stores) | Approver (stores) | Head of procurement | 10.3.1–10.3.4 |
| Transfer | STR | Store officer | Reviewer (stores) | Approver (stores) | Head of procurement | 10.4.1–10.4.4 |
| Stock adjustment | SAJ | Store officer | Chief store officer | Head of procurement | Financial controller | 10.5.1–10.5.4 |

- The steps come from the rule `STORES_WORKFLOW`, which a ministry can change (System › Rules). A step is done by whoever holds that **store duty** in the ministry. The administrator assigns duties under Stores › Stores and duties.
- One person cannot do two steps of the same document. This includes the person who submitted it.
- Every step is signed with the user's signing key, the same way as other decisions.
- A step can **return** the document to its author for correction, or **reject** it. Both need a reason of at least 10 characters. A returned document goes back to draft and starts again from the first step when it is resubmitted.
- The duty holders are notified when a document reaches their step. The author is notified when it is returned, rejected or finalised.

## Receipts against purchase orders (FP 10.1.1, 10.1.2)

- A receipt must be against a purchase order whose commitment is approved, which means it has the visa where one is needed. Each line references a purchase order line and cannot exceed what remains to be received on it. The purchase order shows ordered, received, pending and remaining quantities for each line.
- When the receipt is finalised, stock comes in at the order's unit price and is linked to the commitment and the purchase order. The **goods receipt note** prints in Arabic, English or French with a verification code, a QR code and the people who submitted, reviewed, approved and finalised it.
- **Automatic entry from purchasing (10.1.1).** The rule `STORES_AUTO_RECEIPT` sets the criteria: economic codes, item master code prefixes and a minimum line amount. When a purchase order meets them and is approved, it opens a draft receipt in the ministry's main store for its lines that match a stock item by item master code. The store officer corrects the quantities that actually arrived, adds the delivery note and submits. Outside a demonstration the rule is off until the ministry sets the criteria.

## Requests, issues, transfers, adjustments

- A spending unit raises a **store request**. Once it is finalised, the store officer issues against it. The issue cannot exceed what remains of the request. An issue can also go directly to a unit of the ministry without a request.
- Issues and transfers leave at the weighted average cost. Quantities are checked against the balance of the store, both when the document is submitted and again when it is finalised.
- A **transfer** can go to another store of the same ministry or to another ministry's store. In the second case the item is matched by code in the receiving ministry's catalogue, or created there if it is new.
- An **adjustment** records the counted quantity. The difference is calculated and posted at average cost when the adjustment is finalised.
- Store vouchers (requests, issues, transfers, adjustments) print like the goods receipt note.

## Stores, items and reports (FP 10.6)

- Each ministry has stores. A main store is created for every ministry that holds stock. In the demonstration, the Ministry of Health also has a hospital pharmacy store. Balances are kept per store.
- Items carry an item master code and a category.
- Reports, on screen and downloadable in every export format:
  - item balances by store at a date (10.6.1)
  - item transactions in a period (10.6.2)
  - item reports (10.6.3): valuation by store and category, items to reorder, slow-moving items, consumption by unit, goods received by purchase order and supplier, and documents in progress with the step they wait at and for how long

## Compatibility

The calls of the first version (`POST /api/stock/receipts`, `/issues`, `/adjustments`) still work, but each one now creates a document and submits it into the workflow. A receipt now needs a purchase order line.

## Demonstration (SAMPLE data)

Ministry of Health (MIN-0203) duties:

| Duty | User |
|---|---|
| Reviewer (stores) | `stores.review.health`, Rasha Darwish |
| Approver (stores) | `asst.health` |
| Head of administration | `dep.health` |
| Head of procurement | `proc.health` |
| Chief store officer | `chief.stores.health`, Omar Haddad |
| Financial controller | `fc.health` |

Automatic receipts are switched on for economic codes 2221 and 2211. Gloves (MED-GLV-100) carry item master code 42132203.

The rehearsal `scripts/e2e-fmis-stores-stage11.mjs` walks through the following:
- a receipt from purchasing, taken through all its steps, with the goods receipt note printed
- a request and an issue against it
- an adjustment returned for correction
- the reports and the duties

## Limits of this version

- Duties are assigned per ministry, not per store.
- Valuation is weighted average only.
- There is no barcode scanning. Physical counts are entered as adjustments, one document per count.

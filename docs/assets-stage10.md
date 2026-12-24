# Fixed assets – stage 10 (FP 9)

These are first versions, built on 24 December 2026. They extend the asset register of GRP 4.

| FP | What exists |
|---|---|
| 9.1.5–9.1.8, 9.1.11 | Purchase order number and line, invoice number and line, and supplier on the asset record. They are filled from the payment's invoice and order when the asset is capitalised, and can be changed later. |
| 9.1.14–9.1.18 | Last valuation date (set by a revaluation); quantity and unit of measure; transfer date and the organisation the asset came from (set by a transfer). |
| 9.1.22, 9.1.24 | The organisation an asset is disposed to, and disposal expenses, for whole and part disposals. |
| 9.1.26, 9.1.27 | Model and serial number. Condition and governorate are also recorded, for the reports. |
| 9.2.4 | Depreciation method per class or asset: straight line (what is left spread over the remaining months) or reducing balance (annual rate on the net book value, with the remainder written off at the end of the life). |
| 9.2.6 | Depreciation adjustments up or down, requested by stores or the accountant and approved by the ministry. |
| 9.3.1–9.3.3 | Insurance carrier, policy number, insured value and insured period, and an insurance report showing insured, expired and uninsured assets. |
| 9.4.2 | Reports: asset code listing; register details; assets by organisation, custodian, type, location (with a map by governorate), age, vendor, value and condition. All are on screen and can be downloaded in every format. |
| 9.4.4 | Revaluation report: value before, new value, surplus or deficit, valuer, dates. |
| 9.4.5 | Movements report: acquisitions, transfers, disposals, retirements and other transactions in a period. |
| 9.5.3 | Asset templates (class, description, unit, life, method, model, insurer, memorandum) that fill in a new asset. |
| 9.5.4 | Memorandum assets: in the register for enquiry and reports, with no depreciation or ledger entries, and left out of the statements. |
| 9.5.7 | Transactions: disposal of the whole asset or of part; retirement and reinstatement, whole or part; transfer to another ministry, whole or part; merging two assets; revaluation (elimination method); reclassification; depreciation. Each is requested and then approved by the ministry with an electronic signature. A part becomes its own asset record. |
| 9.5.8 | Reversal of a whole or part disposal, and of a whole or part transfer, also approved by the ministry. A transferred part returns into the asset it came from. |

All changes post to the memorandum accounts `FA:<class>`, `ACD:<class>` and `NET:FIXED-ASSETS`. The trial balance stays balanced, and the cash-basis statements are not affected.

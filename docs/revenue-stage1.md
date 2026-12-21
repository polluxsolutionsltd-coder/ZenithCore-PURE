# Revenue – certificates and licences, revenue years, districts (first version)

This completes the revenue requirements of the RFP (FP 3). Fee amounts, services and the
working of the gateways in the demonstration are **SAMPLE**. The district list is a reference
list of 64 districts, to be confirmed with the Central Bureau of Statistics.

## Certificates and licences for administrative fees (FP 3.2.2)

- **Fee services.** Each government service with an administrative fee is defined with:
  - its names in Arabic, English and French;
  - a non-tax revenue code;
  - the fee;
  - the document it gives (certificate or licence);
  - how long the document is valid.

  Only the Treasury or an administrator defines them.
- **Issuing.** The fee is paid on an official receipt. The revenue officer then issues the
  document for that receipt, in the holder's name. The receipt must be for the service's revenue
  code and at least the fee, from the officer's own office, and can be used only once.
- **Checking.** Each document has a number (`CRT-…` or `LIC-…`) and a verification code. Anyone
  can check it on the public portal with the same form as receipts. The portal shows whether it
  is valid, expired or revoked. A printed copy is also checkable by its print code.
- **Delivery.**
  - Print: PDF in Arabic, English or French, with copy numbers and the print log.
  - Email and SMS: through the outbound message queue, and the officer can send them again.
- **Revoking.** A document issued in error is revoked with a reason, never deleted.
- **TINs.** TINs are issued by class of taxpayer, and payments and arrears are tracked per TIN.
  This part already existed (Taxpayers tab).

### Outbound email and SMS

Messages are queued in the same transaction as the document, then sent through the government
gateways: `EMAIL_GATEWAY_URL` and `SMS_GATEWAY_URL`, called with HTTP POST and a bearer
`MESSAGING_TOKEN`. A failed send is retried with exponential back-off, up to 8 attempts.

With no gateway configured:
- in the demonstration, a **sandbox** marks messages as sent and labels them "sandbox";
- otherwise, messages stay queued with the reason. Nothing is ever shown as sent when it was not.

## Revenue years and the year-end rollover (FP 3.3.3)

- **Completeness check.** It lists what keeps a year open: bank files not posted, collections not
  shared or unclassified, manual sharing waiting, refunds not decided, collector statements not
  banked.
- **Opening the next year (rollover).** The administrator can do this from October. It creates
  the new year's accounts, with the balances of the revenue control accounts carried forward.
  These balances stay provisional while the previous year is open. Reference data is kept rather
  than entered again, and the rollover records how much was carried:
  - classifications;
  - governorates and districts;
  - tax offices, collectors and banks;
  - taxpayers;
  - fee services.
- **Two years open together.** Until the previous year is closed, both years take postings: late
  ones dated in the old year, new ones in the current year.
- **Closing.** The administrator closes the previous year once the check is clear, with a note.
  - The closing balances are frozen and the new year's opening balances become final.
  - From then on the **database itself** refuses any change to the revenue book of the closed
    year. It stays available for viewing and every report.

## Districts (FP 3.4.5)

- Districts sit below the 14 governorates, each with its seat; tax offices are placed in their
  district.
- The **Listing of districts** report (on screen and CSV) gives, for each district:
  - its governorate and seat;
  - its tax offices;
  - the year's collections.

## Tests and rehearsal

- `apps/api/test/fmis-revenue-stage1.test.ts`
- `scripts/e2e-fmis-revenue-stage1.mjs`

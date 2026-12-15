# ZenithCore FMIS – Printed forms (PDF)

The system prints its official forms as PDF documents, in **Arabic** (the official language, the default), **English** or **French**. The server generates them, so every copy is identical wherever it is printed and can be filed or sent as it is.

| Form | Printed from | Who can print it |
|---|---|---|
| Payment request (طلب صرف) | the request's screen | anyone who can open the request |
| Payment order to the Central Bank (أمر دفع) | the request's payment order | anyone who can open the request |
| Commitment certificate (شهادة حجز اعتماد) | Procurement → Commitments | anyone who can see the commitment |
| Allotment release warrant (إذن إطلاق اعتمادات) | Releases → Warrants | anyone who can see the warrant |
| Purchase order (أمر شراء) | an awarded procurement | anyone who can see the procurement |
| Payslip (قسيمة راتب) | Payroll → a run's lines | payroll viewers |
| Revenue receipt (إيصال قبض) | Receipts | anyone who can see the receipt |

Each form is built from the same service call as its screen, so a user who cannot see a record cannot print it.

## What every form carries

- **Issuing body** (country, ministry, directorate), the **form number and date**, and the title in the form's language with the title in the other official language underneath.
- **Original or copy.** The first print of a record is marked *Original* (الأصل). Every later print is *Copy n* (نسخة رقم n). Every print is logged (`print_log`) and written to the audit trail (`form.printed`, with the copy number and language).
- **Amount in words.** In Arabic this follows Syrian public-finance usage, for example «فقط مليون ومئتان وخمسون ألف ليرة سورية لا غير». The number agrees with what it counts: ثلاث ليرات but ثلاثة دولارات and ثلاثة آلاف. The noun is singular, dual, plural or accusative according to the last two digits. Duals in construct drop their *nūn* (مئتا ليرة، ألفا ليرة). Piastres and cents are written out. English and French follow their own rules (French: *quatre-vingts*, *deux cents*, *mille*, *un million de*).
- **Electronic approvals.** Each step, with who decided, when, and the key fingerprint of their electronic signature. There is also space for a handwritten signature and stamp where the regulations require them.
- **Verification.** A code (an HMAC of the facts the form states: amount, beneficiary, IBAN, line, and so on) and a QR code that opens the public portal at that code. Anyone holding the paper can check:
  - that the system issued it
  - the form's number, amount and party
  - when it was first printed and how many copies exist
  - where the record stands now (for example, *Settled*)
  
  A made-up code is rejected. The data fingerprint is printed in the footer.
- **Footer.** Who printed it and when, and *page n of m*.
- **Demonstration watermark.** With `DEMO_MODE=1`, a diagonal watermark says "SAMPLE – demonstration data" (نموذج تجريبي – بيانات غير حقيقية). It never appears in production.

## How it is built

No browser or office software is involved. The PDF comes from three small parts, all in the repository:

- **Text shaping:** HarfBuzz, the shaping engine used by Chrome, Firefox and Android, compiled to WebAssembly (`apps/api/src/vendor/harfbuzz`, MIT licence).
  - It joins Arabic letters in their initial, medial and final forms and makes ligatures such as لا.
  - It positions marks as the font specifies.
  - The font is IBM Plex Sans Arabic, the typeface of the application's screens (SIL Open Font License).
- **Right-to-left layout** (`lib/pdf/text.ts`): the parts of the Unicode bidirectional algorithm that forms need (rules W7, N1–N2, I1–I2 and L2).
  - Arabic lines with numbers, codes and IBANs inside them read correctly.
  - Text with no Arabic in it (codes, IBANs, Latin names) is laid out left to right even on an Arabic form.
  - One layout serves both directions, because positions are measured from the start edge.
- **PDF writer** (`lib/pdf/pdf.ts`), producing PDF 1.7:
  - **Fonts:** Type 0 / CIDFontType2 with Identity-H, so any glyph HarfBuzz chooses can be drawn. Only the glyphs used are embedded (HarfBuzz subsetter), which keeps a form at 30–55 KB.
  - **Copying and searching text:** a ToUnicode map, and ActualText on every line, so Arabic copies and searches in its reading order.
  - **Viewer settings:** the document language and the right-to-left reading direction for Arabic.
  - **Page content:** compressed streams, JPEG images, and transparency for the watermark.

## Checks

- **`apps/api/test/print.test.ts`:**
  - amounts in words (Arabic agreement, English, French)
  - shaping: the lam-alef ligature and contextual forms
  - right-to-left order
  - every form as a well-formed PDF: object offsets checked, plus `qpdf --check` where installed. Each must contain its Arabic title and the amount in words, and stay under 120 KB.
  - permissions (401 without signing in, 404 for another ministry's unit, 403 for a payslip outside payroll)
  - copy numbering, the audit entry, and the public check
- **`scripts/e2e-print.mjs`:**
  - prints all seven forms in Arabic, and the payment request in English and French
  - renders each first page to an image for review
  - uses the print control on a request in the browser
  - checks a real code and a made-up code on the public portal
- **`scripts/e2e-a11y.mjs`** covers the new controls and the public check.

## Limits, and what is next

- **Arabic wording should be proofread** by the Ministry before go-live: the titles, labels, and the amount in words for large and unusual amounts. The forms' wording is in `apps/api/src/modules/print/labels.ts`.
- **Layout follows common Arab public-finance practice.** The Ministry's official form layouts (letterhead, numbering, fields required by Syrian regulations) are not yet known. When the RFP or the Ministry supplies them, each form can be matched to them. The issuing-body lines, labels and fields are data, not code.
- **No state emblem.** The forms carry no emblem: only the ZenithCore mark. An official emblem would be added only with the Ministry's authorisation.
- **The PDF is not digitally signed.** The approvals inside the form are signed electronically, but the PDF file itself does not yet carry a PAdES signature. That needs the Ministry's certificate authority.
- **No PDF/A archival profile yet.** Bulk printing (every payslip of a ministry in one file) is not yet available either. Both can be added on the same writer.
- **Bidi simplifications.** Right-to-left layout does not handle explicit embedding marks or paired-bracket rule N0. Mixed text such as "شركة (Name Co.)" therefore places the final full stop where a browser would. Forms built from the system's own data rarely need more.

## Adding a form

Add a builder to `modules/print/print.service.ts`. It loads the record through the service the screen uses, returns the facts to fingerprint, and lays out the body with `section`, `fields`, `table`, `amount`, `note` and `signatures`. Then add its wording to `labels.ts`, and a `PrintButton` with `form="…"` where the record is shown.

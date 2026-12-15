// Types for the vendored QR Code Generator for JavaScript (qrcode-generator 1.5.2,
// Copyright (c) 2009 Kazuhiko Arase, MIT licence – see qrcode-generator.js).
// Only the part ZenithCore uses.
interface QRCode {
  addData(data: string, mode?: "Numeric" | "Alphanumeric" | "Byte" | "Kanji"): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}
declare function qrcode(typeNumber: number, errorCorrectionLevel: "L" | "M" | "Q" | "H"): QRCode;
export default qrcode;

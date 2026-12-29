import { describe, it, expect } from "vitest";
import QRCode from "qrcode";
import { decodeLuma, lumaOf } from "@/lib/barcode-decode";

// The reader used on phones whose browser has none of its own. Invented numbers.
function qrPicture(text: string, cell = 6, quiet = 4) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size, size = (n + quiet * 2) * cell;
  const rgba = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!qr.modules.get(y, x)) continue;
    for (let dy = 0; dy < cell; dy++) for (let dx = 0; dx < cell; dx++) {
      const p = (((y + quiet) * cell + dy) * size + (x + quiet) * cell + dx) * 4;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = 0;
    }
  }
  return { rgba, size };
}

describe("reading a barcode out of a picture", () => {
  it("reads a QR code", () => {
    const { rgba, size } = qrPicture("GYGTEST7K2P");
    expect(decodeLuma(lumaOf(rgba, size, size), size, size)).toBe("GYGTEST7K2P");
  });
  it("reads a link whole — the number is found in it afterwards (lib/ticket-scan)", () => {
    const { rgba, size } = qrPicture("https://tickets.example.test/v/GYGTEST7K2P");
    expect(decodeLuma(lumaOf(rgba, size, size), size, size)).toBe("https://tickets.example.test/v/GYGTEST7K2P");
  });
  it("answers null for a picture with no barcode, and reads the next one after it", () => {
    const blank = new Uint8ClampedArray(200 * 200).fill(255);
    expect(decodeLuma(blank, 200, 200)).toBeNull();
    const { rgba, size } = qrPicture("FOLK-T900000001");
    expect(decodeLuma(lumaOf(rgba, size, size), size, size)).toBe("FOLK-T900000001");
  });
});

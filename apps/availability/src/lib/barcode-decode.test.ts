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

// Code 128, digits in pairs, as Viator prints its booking number. Drawn here; invented numbers.
const PAIRS: Record<number, string> = { 90: "214121", 12: "112232", 34: "131123", 56: "331121", 78: "241112" };
function code128Picture(digits: string, checkPattern: string, { cell = 4, frame = 0, gap = 60 } = {}) {
  const codes = digits.match(/../g)!.map(Number);
  const runs = ["211232", ...codes.map((c) => PAIRS[c]), checkPattern, "2331112"].join("");
  const bars: boolean[] = [];
  [...runs].forEach((n, i) => { for (let k = 0; k < Number(n) * cell; k++) bars.push(i % 2 === 0); });
  const width = frame + gap + bars.length + gap + frame, height = 120;
  const luma = new Uint8ClampedArray(width * height).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inFrame = x < frame || x >= width - frame;
    if (inFrame || bars[x - frame - gap]) luma[y * width + x] = 0;
  }
  return { luma, width, height };
}

describe("reading a striped barcode (Viator's ticket)", () => {
  const NUMBER = "9012345678", CHECK = "132212";
  it("reads the number", () => {
    const p = code128Picture(NUMBER, CHECK);
    expect(decodeLuma(p.luma, p.width, p.height)).toBe(NUMBER);
  });
  it("reads it with a dark frame beside it, as on the ticket (31 Dec 2026)", () => {
    const p = code128Picture(NUMBER, CHECK, { frame: 12 });
    expect(decodeLuma(p.luma, p.width, p.height)).toBe(NUMBER);
  });
});

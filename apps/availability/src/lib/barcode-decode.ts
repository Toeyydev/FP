// Reads a barcode out of one picture — QR and the striped kinds (Code 128 and the rest) — for
// phones whose browser cannot do it itself (iPhone). No camera and no page here: it takes the
// picture as brightness values, so it is the same code on the phone and in a test.
import { BinaryBitmap, BitArray, Code128Reader, DecodeHintType, HybridBinarizer, MultiFormatReader, NotFoundException, RGBLuminanceSource } from "@zxing/library";

// The library (0.21.3, and still 0.23.0) cannot read a Code 128 barcode with anything dark to
// its left: sliding its window along the row, it shortens the six counters to four and never
// matches a start pattern again. A Viator ticket has a green frame there, so no iPhone could
// read one (31 Dec 2026). This is the same search with the window kept at six.
const START_PATTERNS: readonly (readonly [number, readonly number[]])[] = [[103, [2, 1, 1, 4, 1, 2]], [104, [2, 1, 1, 2, 1, 4]], [105, [2, 1, 1, 2, 3, 2]]];

/** How far these six runs are from a start pattern (0 = exact), as the library measures it. */
function distance(runs: number[], pattern: readonly number[]): number {
  const total = runs.reduce((a, b) => a + b, 0), modules = 11;
  if (total < modules) return Infinity;
  const unit = total / modules;
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    const off = Math.abs(runs[i] - pattern[i] * unit);
    if (off > 0.7 * unit) return Infinity;
    sum += off;
  }
  return sum / total;
}

function findStartPattern(row: BitArray): Int32Array {
  const width = row.getSize();
  let start = row.getNextSet(0), dark = true;
  let runs = [0];
  for (let i = start; i < width; i++) {
    if (row.get(i) === dark) { runs[runs.length - 1]++; continue; }
    if (runs.length === 6) {
      let best = 0.25, code = -1;
      for (const [c, pattern] of START_PATTERNS) { const d = distance(runs, pattern); if (d < best) { best = d; code = c; } }
      // White before it, at least half the pattern's width.
      if (code >= 0 && row.isRange(Math.max(0, Math.floor(start - (i - start) / 2)), start, false)) return Int32Array.from([start, i, code]);
      start += runs[0] + runs[1];
      runs = runs.slice(2);
    }
    runs.push(1);
    dark = !dark;
  }
  throw new NotFoundException();
}
(Code128Reader as unknown as { findStartPattern: typeof findStartPattern }).findStartPattern = findStartPattern;

const reader = new MultiFormatReader();
const HINTS = new Map<DecodeHintType, unknown>([[DecodeHintType.TRY_HARDER, true]]);

/** Brightness (0 dark – 255 light) of each pixel, row by row, from RGBA pixels. */
export function lumaOf(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = (rgba[p] * 306 + rgba[p + 1] * 601 + rgba[p + 2] * 117) >> 10;
  return out;
}

/** The text of the barcode in this picture, or null when none can be read. */
export function decodeLuma(luma: Uint8ClampedArray, width: number, height: number): string | null {
  try {
    const text = reader.decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luma, width, height))), HINTS).getText();
    return text?.trim() || null;
  } catch {
    return null; // nothing readable in this frame — the next one may be sharper
  } finally {
    reader.reset();
  }
}

// Reads a barcode out of one picture — QR and the striped kinds (Code 128 and the rest) — for
// phones whose browser cannot do it itself (iPhone). No camera and no page here: it takes the
// picture as brightness values, so it is the same code on the phone and in a test.
import { BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatReader, RGBLuminanceSource } from "@zxing/library";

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

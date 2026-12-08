import { detectEncoding, type Encoding } from './encoding.js';
import { GSM7_EXTENSION } from './gsm7.js';

/**
 * Units that fit in one segment.
 * `single` is for a message that fits in one segment. `multi` is for each segment of a
 * longer message, which loses some room to the header that joins the parts.
 */
const SEGMENT_SIZE: Record<Encoding, { single: number; multi: number }> = {
  GSM7: { single: 160, multi: 153 },
  UCS2: { single: 70, multi: 67 },
};

export interface SegmentCount {
  encoding: Encoding;
  // GSM-7 characters (extension characters count 2) or UTF-16 code units for UCS-2
  units: number;
  segments: number;
}

/**
 * Encoding, size and segment count of a message.
 *
 * A long message is split one character at a time, so a 2-unit character
 * (a GSM-7 extension character, or an emoji in UCS-2) is never cut across two segments.
 */
export function countSegments(text: string): SegmentCount {
  const encoding = detectEncoding(text);
  const size = SEGMENT_SIZE[encoding];

  const unitsPerChar = Array.from(text, (char) => unitsOf(char, encoding));

  const units = unitsPerChar.reduce((sum, cost) => sum + cost, 0);

  if (units <= size.single) {
    return { encoding, units, segments: units === 0 ? 0 : 1 };
  }

  let segments = 1;
  let used = 0;
  for (const cost of unitsPerChar) {
    if (used + cost > size.multi) {
      segments++;
      used = 0;
    }
    used += cost;
  }
  return { encoding, units, segments };
}

// One character (code point): 1 or 2 units
function unitsOf(char: string, encoding: Encoding): number {
  if (encoding === 'GSM7') return GSM7_EXTENSION.has(char) ? 2 : 1;
  // UCS-2 counts UTF-16 code units, so characters outside the BMP (most emoji) cost 2
  return char.length;
}

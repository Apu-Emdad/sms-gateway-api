import type { Encoding } from './encoding.js';
import { countSegments } from './segments.js';

// One row of the price table: country prefix without "+", price in minor units
export interface PriceRule {
  prefix: string;
  pricePerSegment: number;
}

export interface Quote {
  encoding: Encoding;
  segments: number;
  pricePerSegment: number;
  price: number;
}

/**
 * The price rule for an E.164 number, or null when no prefix matches.
 * When several prefixes match (e.g. "1" and "1242"), the longest one wins.
 */
export function findPrice(to: string, prices: PriceRule[]): PriceRule | null {
  const digits = to.startsWith('+') ? to.slice(1) : to;
  let best: PriceRule | null = null;
  for (const rule of prices) {
    if (!digits.startsWith(rule.prefix)) continue;
    if (!best || rule.prefix.length > best.prefix.length) best = rule;
  }
  return best;
}

// Encoding, segments and price of a message; null when the destination has no price
export function quote(
  to: string,
  text: string,
  prices: PriceRule[],
): Quote | null {
  const rule = findPrice(to, prices);
  if (!rule) return null;

  const { encoding, segments } = countSegments(text);
  return {
    encoding,
    segments,
    pricePerSegment: rule.pricePerSegment,
    price: segments * rule.pricePerSegment,
  };
}

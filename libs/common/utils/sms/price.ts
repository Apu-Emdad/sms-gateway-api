import type { Encoding } from './encoding.js';
import { countSegments } from './segments.js';

// one row of the price table: country prefix without "+", price in minor units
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

export function findPricePerSegment(
  to: string,
  prices: PriceRule[],
): number | null {
  const digits = to.startsWith('+') ? to.slice(1) : to;
  let best: PriceRule | null = null;
  for (const rule of prices) {
    if (!digits.startsWith(rule.prefix)) continue;
    if (!best || rule.prefix.length > best.prefix.length) best = rule;
  }
  return best ? best.pricePerSegment : null;
}

// encoding, segments and price of a message; null when the destination has no price
export function quote(
  to: string,
  text: string,
  prices: PriceRule[],
): Quote | null {
  const pricePerSegment = findPricePerSegment(to, prices);
  if (pricePerSegment === null) return null;

  const { encoding, segments } = countSegments(text);
  return {
    encoding,
    segments,
    pricePerSegment,
    price: segments * pricePerSegment,
  };
}

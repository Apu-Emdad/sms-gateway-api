import { isE164 } from './phone.js';
import { findPrice, quote, type PriceRule } from './price.js';

// Same as prisma/seed.ts
const prices: PriceRule[] = [
  { prefix: '880', pricePerSegment: 35 },
  { prefix: '971', pricePerSegment: 120 },
];

describe('isE164', () => {
  it.each(['+8801711000001', '+971501234567', '+12025550123'])(
    'accepts %s',
    (phone) => expect(isE164(phone)).toBe(true),
  );

  it.each([
    '01711000001', // no country code
    '8801711000001', // no +
    '+880 1711 000001', // spaces
    '+880-1711-000001', // dashes
    '+0123456789', // country code can't start with 0
    '+1234567', // too short
    '+1234567890123456', // more than 15 digits
    '',
  ])('rejects "%s"', (phone) => expect(isE164(phone)).toBe(false));
});

describe('findPrice', () => {
  it('finds the price by country prefix', () => {
    expect(findPrice('+8801711000001', prices)?.pricePerSegment).toBe(35);
    expect(findPrice('+971501234567', prices)?.pricePerSegment).toBe(120);
  });

  it('returns null when no prefix matches', () => {
    expect(findPrice('+12025550123', prices)).toBeNull();
  });

  it('uses the longest matching prefix', () => {
    const withLonger = [...prices, { prefix: '88017', pricePerSegment: 30 }];
    expect(findPrice('+8801711000001', withLonger)?.pricePerSegment).toBe(30);
    expect(findPrice('+8801911000001', withLonger)?.pricePerSegment).toBe(35);
  });
});

describe('quote', () => {
  it('prices segments x price per segment', () => {
    expect(quote('+8801711000001', 'a'.repeat(161), prices)).toEqual({
      encoding: 'GSM7',
      segments: 2,
      pricePerSegment: 35,
      price: 70,
    });
    expect(quote('+971501234567', 'আপনার OTP 123456', prices)).toEqual({
      encoding: 'UCS2',
      segments: 1,
      pricePerSegment: 120,
      price: 120,
    });
  });

  it('returns null for a destination with no price', () => {
    expect(quote('+12025550123', 'Hello', prices)).toBeNull();
  });
});

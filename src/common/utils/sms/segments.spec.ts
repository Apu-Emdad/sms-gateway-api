import { detectEncoding } from './encoding.js';
import { countSegments } from './segments.js';

describe('detectEncoding', () => {
  it('uses GSM-7 for plain text, including basic and extension characters', () => {
    expect(detectEncoding('Your OTP is 123456')).toBe('GSM7');
    expect(detectEncoding('Price: 5€ [promo] {x} ~ \\ ^ |')).toBe('GSM7');
    expect(detectEncoding('Über? Ñ é ß Δ ¿')).toBe('GSM7');
  });

  it('uses UCS-2 when any character is outside GSM 03.38', () => {
    expect(detectEncoding('আপনার OTP 123456')).toBe('UCS2');
    expect(detectEncoding('Thanks 😀')).toBe('UCS2');
    expect(detectEncoding('ç')).toBe('UCS2'); // only capital Ç is in the set
  });
});

describe('countSegments: GSM-7', () => {
  it.each([
    [0, 0],
    [1, 1],
    [160, 1],
    [161, 2],
    [306, 2],
    [307, 3],
  ])('%i characters -> %i segments', (length, segments) => {
    expect(countSegments('a'.repeat(length))).toEqual({
      encoding: 'GSM7',
      units: length,
      segments,
    });
  });

  it('counts an extension character as 2', () => {
    expect(countSegments('€').units).toBe(2);
    expect(countSegments('a'.repeat(158) + '€')).toMatchObject({
      units: 160,
      segments: 1,
    });
    expect(countSegments('a'.repeat(159) + '€')).toMatchObject({
      units: 161,
      segments: 2,
    });
  });

  it('never splits an extension character across two segments', () => {
    // 306 units would fit in 2 x 153, but the € can't start at unit 153 of segment 1
    const text = 'a'.repeat(152) + '€' + 'a'.repeat(152);
    expect(countSegments(text)).toMatchObject({ units: 306, segments: 3 });
  });
});

describe('countSegments: UCS-2', () => {
  it.each([
    [70, 1],
    [71, 2],
    [134, 2],
    [135, 3],
  ])('%i Bangla characters -> %i segments', (length, segments) => {
    expect(countSegments('অ'.repeat(length))).toEqual({
      encoding: 'UCS2',
      units: length,
      segments,
    });
  });

  it('counts an emoji as 2 units', () => {
    expect(countSegments('😀')).toEqual({
      encoding: 'UCS2',
      units: 2,
      segments: 1,
    });
    expect(countSegments('অ'.repeat(68) + '😀').segments).toBe(1);
    expect(countSegments('অ'.repeat(69) + '😀').segments).toBe(2);
  });

  it('never splits an emoji across two segments', () => {
    const text = 'অ'.repeat(66) + '😀' + 'অ'.repeat(66);
    expect(countSegments(text)).toMatchObject({ units: 134, segments: 3 });
  });
});

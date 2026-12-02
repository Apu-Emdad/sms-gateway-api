import { GSM7_BASIC, GSM7_EXTENSION } from './gsm7.js';

export type Encoding = 'GSM7' | 'UCS2';

// GSM-7 when every character is in the GSM 03.38 sets, otherwise UCS-2
export function detectEncoding(text: string): Encoding {
  for (const char of text) {
    if (!GSM7_BASIC.has(char) && !GSM7_EXTENSION.has(char)) return 'UCS2';
  }
  return 'GSM7';
}

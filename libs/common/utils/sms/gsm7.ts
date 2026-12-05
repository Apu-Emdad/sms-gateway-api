/**
 * GSM 03.38 character sets
 *
 * A message that uses only these characters is sent as GSM-7.
 * Basic characters cost 1 unit. Extension characters cost 2, because each is sent
 * as an escape character plus the character itself.
 */

// The basic set, without the escape character (0x1B), which is not text
const BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

// The extension set: form feed and ^ { } \ [ ~ ] | €
const EXTENSION = '\f^{}\\[~]|€';

export const GSM7_BASIC = new Set(BASIC);
export const GSM7_EXTENSION = new Set(EXTENSION);

// the basic set, without the escape character (0x1B), which is not text
const BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';

// the extension set: form feed and ^ { } \ [ ~ ] | €
const EXTENSION = '\f^{}\\[~]|€';

export const GSM7_BASIC = new Set(BASIC);
export const GSM7_EXTENSION = new Set(EXTENSION);

// Carrier DLR status (its own spelling) to the message's final status
export const DLR_TO_MESSAGE_STATUS = {
  DELIVRD: 'DELIVERED',
  UNDELIV: 'UNDELIVERED',
  EXPIRED: 'EXPIRED',
} as const;

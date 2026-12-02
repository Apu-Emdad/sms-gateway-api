// Redis pub/sub channel: the send API publishes on it after saving messages, idle workers wake up
export const NEW_MESSAGES_CHANNEL = 'queue:new-messages';

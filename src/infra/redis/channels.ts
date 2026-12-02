// Redis pub/sub channel: the send API publishes on it after saving messages, idle workers wake up
export const NEW_MESSAGES_CHANNEL = 'queue:new-messages';

// Redis pub/sub channel: every message status change, for the live stream (GET /v1/stream)
export const MESSAGE_STATUS_CHANNEL = 'message-status';

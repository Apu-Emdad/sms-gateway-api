import type { Prisma } from '@app/infra/generated/prisma/client.js';

export async function createWebhookOutbox(
  tx: Prisma.TransactionClient,
  messageId: bigint,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO webhook_deliveries (tenant_id, message_id, url, payload, updated_at)
    SELECT m.tenant_id, m.id, t.callback_url,
      jsonb_build_object(
        'message_id', m.uid,
        'status', m.status,
        'client_ref', m.client_ref,
        'to', m.to_number,
        'segments', m.segments,
        'price', m.price,
        'error', m.last_error,
        'completed_at', to_char(m.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ),
      now()
    FROM messages m
    JOIN tenants t ON t.id = m.tenant_id
    WHERE m.id = ${messageId} AND t.callback_url IS NOT NULL
    ON CONFLICT (message_id) DO NOTHING`;
}

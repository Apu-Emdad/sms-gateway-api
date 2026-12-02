import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Result } from '../../common/interfaces/result.interface.js';
import { quote, type Quote } from '../../common/utils/sms/price.js';
import type { Tenant } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { NEW_MESSAGES_CHANNEL } from '../../infra/redis/channels.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import type { SendBatchDto } from './dto/send-batch.dto.js';
import type { SendMessageDto } from './dto/send-message.dto.js';
import { IdempotencyService } from './idempotency.service.js';

type Route = 'single' | 'batch';

interface AcceptedMessage {
  id: string;
  status: string;
  encoding: string;
  segments: number;
  price: number;
  clientRef: string | null;
}

/**
 * Send API
 *
 * Prices each message, then in one transaction: takes the money from the balance,
 * saves the messages as ACCEPTED, and writes a ledger CHARGE and an event for each.
 * The worker sends them later. A batch is all or nothing.
 */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly redis: RedisService,
  ) {}

  async sendOne(
    tenant: Tenant,
    dto: SendMessageDto,
    idempotencyKey?: string,
  ): Promise<Result> {
    return this.accept(tenant, 'single', [dto], idempotencyKey);
  }

  async sendBatch(
    tenant: Tenant,
    dto: SendBatchDto,
    idempotencyKey?: string,
  ): Promise<Result> {
    return this.accept(tenant, 'batch', dto.messages, idempotencyKey);
  }

  private async accept(
    tenant: Tenant,
    route: Route,
    items: SendMessageDto[],
    idempotencyKey?: string,
  ): Promise<Result> {
    const quotes = await this.getQuotes(route, items);
    const total = quotes.reduce((sum, item) => sum + item.price, 0);

    let created = false;
    const response = await this.prisma.$transaction(async (tx) => {
      // 1. idempotency-Key: a repeat gets the saved response and creates nothing
      let keyId: bigint | undefined;
      if (idempotencyKey) {
        const claim = await this.idempotency.claim(
          tx,
          tenant.id,
          idempotencyKey,
          { route, items },
        );
        if (claim.kind === 'replay') return claim.result;
        keyId = claim.keyId;
      }

      // 2. charge: one conditional update.
      const { count: charged } = await tx.tenant.updateMany({
        where: { id: tenant.id, balance: { gte: total } },
        data: { balance: { decrement: total } },
      });

      if (charged === 0) {
        throw new HttpException(
          { message: 'Insufficient balance', error: 'Payment Required' },
          HttpStatus.PAYMENT_REQUIRED,
        );
      }

      // 3. messages, ready for the worker
      const messages = await tx.message.createManyAndReturn({
        data: items.map((item, index) => ({
          tenantId: tenant.id,
          toNumber: item.to,
          sender: item.from,
          text: item.text,
          clientRef: item.client_ref ?? null,
          encoding: quotes[index].encoding,
          segments: quotes[index].segments,
          price: quotes[index].price,
        })),
        select: {
          id: true,
          uid: true,
          status: true,
          encoding: true,
          segments: true,
          price: true,
          clientRef: true,
        },
      });

      // 4. udpate ledger CHARGE
      await tx.ledgerEntry.createMany({
        data: messages.map((message) => ({
          tenantId: tenant.id,
          messageId: message.id,
          type: 'CHARGE' as const,
          amount: message.price,
        })),
      });

      // 5. ACCEPTED event per message
      await tx.messageEvent.createMany({
        data: messages.map((message) => ({
          messageId: message.id,
          status: 'ACCEPTED' as const,
        })),
      });

      const accepted: AcceptedMessage[] = messages.map((message) => ({
        id: message.uid,
        status: message.status,
        encoding: message.encoding,
        segments: message.segments,
        price: message.price,
        clientRef: message.clientRef,
      }));
      const result: Result =
        route === 'single'
          ? {
              status: HttpStatus.ACCEPTED,
              message: 'Message accepted',
              data: accepted[0],
            }
          : {
              status: HttpStatus.ACCEPTED,
              message: 'Messages accepted',
              data: {
                count: accepted.length,
                totalPrice: total,
                messages: accepted,
              },
            };

      // 5. Saved with the messages, for a repeat of this request
      if (keyId !== undefined) {
        await this.idempotency.saveResponse(tx, keyId, result);
      }
      created = true;
      return result;
    });

    //6. Wakes idle workers, after the commit so they can already see the new messages.
    if (created) {
      this.redis.publish(NEW_MESSAGES_CHANNEL, '1').catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Could not wake the workers: ${reason}`);
      });
    }

    return response;
  }

  /**
   * Encoding, segments and price of every message. Rejects the whole request when any
   * destination has no price, naming each one, like a validation error.
   */
  private async getQuotes(
    route: Route,
    items: SendMessageDto[],
  ): Promise<Quote[]> {
    const prices = await this.prisma.price.findMany({
      select: { prefix: true, pricePerSegment: true },
    });

    const quotes: Quote[] = [];
    const errors: string[] = [];

    items.forEach((item, index) => {
      const itemQuote = quote(item.to, item.text, prices);
      if (itemQuote) quotes.push(itemQuote);
      else {
        const field = route === 'single' ? 'to' : `messages.${index}.to`;
        errors.push(`${field}: no price for destination ${item.to}`);
      }
    });
    if (errors.length) throw new BadRequestException(errors);
    return quotes;
  }
}

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Result } from '@app/common/interfaces/result.interface.js';
import { quote, type Quote } from '@app/common/utils/sms/price.js';
import { countSegments } from '@app/common/utils/sms/segments.js';
import type { Prisma, Tenant } from '@app/infra/generated/prisma/client.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { WORKER_WAKE_CHANNEL } from '@app/infra/redis/channels.js';
import { RedisService } from '@app/infra/redis/redis.service.js';
import { StatusPublisher } from '@app/infra/redis/status-publisher.service.js';
import type {
  ListMessagesDto,
  QuoteMessageDto,
  SendBatchDto,
  SendMessageDto,
} from './messages.dto.js';
import { IdempotencyService } from './idempotency.service.js';

type Mode = 'single' | 'batch';

// What the read APIs show of a message: the uid, never the internal id
const MESSAGE_FIELDS = {
  uid: true,
  toNumber: true,
  sender: true,
  text: true,
  clientRef: true,
  encoding: true,
  segments: true,
  price: true,
  status: true,
  attempts: true,
  lastError: true,
  createdAt: true,
  submittedAt: true,
  completedAt: true,
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof MESSAGE_FIELDS }>;

const toMessageView = ({ toNumber, sender, ...rest }: MessageRow) => ({
  to: toNumber,
  from: sender,
  ...rest,
});

interface AcceptedMessage {
  uid: string;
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
    private readonly statusPublisher: StatusPublisher,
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
    mode: Mode,
    messages: SendMessageDto[],
    idempotencyKey?: string,
  ): Promise<Result> {
    const quotes = await this.getQuotes(mode, messages);
    const total = quotes.reduce((sum, item) => sum + item.price, 0);

    let created = false;
    let createdMessages: { uid: string; to: string; text: string }[] = [];

    const response = await this.prisma.$transaction(async (tx) => {
      // 1. idempotency-Key: a repeat gets the saved response and creates nothing
      let idempotencyKeyId: bigint | undefined;
      if (idempotencyKey) {
        const claim = await this.idempotency.claim(
          tx,
          tenant.id,
          idempotencyKey,
          { mode, messages },
        );
        if (claim.kind === 'replay') return claim.result;
        idempotencyKeyId = claim.keyId;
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
      const savedMessages = await tx.message.createManyAndReturn({
        data: messages.map((item, index) => ({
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
          toNumber: true,
          text: true,
          status: true,
          encoding: true,
          segments: true,
          price: true,
          clientRef: true,
        },
      });

      // 4. udpate ledger CHARGE
      await tx.ledgerEntry.createMany({
        data: savedMessages.map((message) => ({
          tenantId: tenant.id,
          messageId: message.id,
          type: 'CHARGE',
          amount: message.price,
        })),
      });

      // 5. ACCEPTED event per message
      await tx.messageEvent.createMany({
        data: savedMessages.map((message) => ({
          messageId: message.id,
          status: 'ACCEPTED',
        })),
      });

      const accepted: AcceptedMessage[] = savedMessages.map((message) => ({
        uid: message.uid,
        status: message.status,
        encoding: message.encoding,
        segments: message.segments,
        price: message.price,
        clientRef: message.clientRef,
      }));

      const result: Result =
        mode === 'single'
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

      // 6. Saved with the messages, for a repeat of this request
      if (idempotencyKeyId !== undefined) {
        await this.idempotency.saveResponse(tx, idempotencyKeyId, result);
      }

      created = true;
      createdMessages = savedMessages.map((message) => ({
        uid: message.uid,
        to: message.toNumber,
        text: message.text,
      }));

      return result;
    });

    //7. Wakes idle workers, after the commit so they can already see the new messages.
    if (created) {
      this.redis.publish(WORKER_WAKE_CHANNEL, '1').catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Could not wake the workers: ${reason}`);
      });
      // 8. Live stream: the new messages appear as ACCEPTED
      this.statusPublisher.publish(
        createdMessages.map((message) => ({
          tenantId: tenant.id,
          ...message,
          status: 'ACCEPTED' as const,
        })),
      );
    }

    return response;
  }

  /**
   * The tenant's messages, newest first, with optional filters and paging.
   * Always limited to the calling tenant.
   */
  async list(tenant: Tenant, dto: ListMessagesDto): Promise<Result> {
    const filter: Prisma.MessageWhereInput = { tenantId: tenant.id };

    if (dto.status) {
      filter.status = dto.status;
    }

    if (dto.client_ref) {
      filter.clientRef = dto.client_ref;
    }

    if (dto.from || dto.to) {
      const createdAt: Prisma.DateTimeFilter = {};
      if (dto.from) createdAt.gte = new Date(dto.from);
      if (dto.to) createdAt.lt = new Date(dto.to);
      filter.createdAt = createdAt;
    }

    const [rows, total] = await Promise.all([
      this.prisma.message.findMany({
        where: filter,
        select: MESSAGE_FIELDS,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (dto.page - 1) * dto.limit,
        take: dto.limit,
      }),
      this.prisma.message.count({ where: filter }),
    ]);

    return {
      status: HttpStatus.OK,
      message: 'Messages found',
      data: {
        items: rows.map(toMessageView),
        page: dto.page,
        limit: dto.limit,
        total,
      },
    };
  }

  /**
   * One message with its event history, oldest event first.
   * Another tenant's message is "not found", so its existence is not revealed.
   */
  async findOne(tenant: Tenant, uid: string): Promise<Result> {
    const message = await this.prisma.message.findFirst({
      where: { uid, tenantId: tenant.id },
      select: {
        ...MESSAGE_FIELDS,
        events: {
          select: { status: true, note: true, createdAt: true },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!message) throw new NotFoundException('Message not found');

    const { events, ...row } = message;
    return {
      status: HttpStatus.OK,
      message: 'Message found',
      data: {
        ...toMessageView(row),
        events: events.map((event) => ({
          status: event.status,
          note: event.note,
          at: event.createdAt,
        })),
      },
    };
  }

  /**
   * What a message would cost, without sending or saving anything.
   * Same rules as sending; the dashboard calls it while the text is typed.
   */
  async getQuote(dto: QuoteMessageDto): Promise<Result> {
    const [messageQuote] = await this.getQuotes('single', [dto]);
    return {
      status: HttpStatus.OK,
      message: 'Quote ready',
      data: {
        ...messageQuote,
        // GSM-7 characters (extension characters count 2) or UTF-16 units for UCS-2
        units: countSegments(dto.text).units,
      },
    };
  }

  /**
   * Encoding, segments and price of every message. Rejects the whole request when any
   * destination has no price, naming each one, like a validation error.
   */
  private async getQuotes(
    mode: Mode,
    messages: QuoteMessageDto[],
  ): Promise<Quote[]> {
    const prices = await this.prisma.price.findMany({
      select: { prefix: true, pricePerSegment: true },
    });

    const quotes: Quote[] = [];
    const errors: string[] = [];

    messages.forEach((item, index) => {
      const itemQuote = quote(item.to, item.text, prices);
      if (itemQuote) quotes.push(itemQuote);
      else {
        const field = mode === 'single' ? 'to' : `messages.${index}.to`;
        errors.push(`${field}: no price for destination ${item.to}`);
      }
    });
    if (errors.length) throw new BadRequestException(errors);
    return quotes;
  }
}

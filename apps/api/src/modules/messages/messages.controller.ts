import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentTenant } from '@app/common/decorators/current-tenant.decorator.js';
import {
  checkIdempotencyKey,
  IDEMPOTENCY_HEADER,
} from '@app/common/utils/idempotency-key.js';
import type { Tenant } from '@app/infra/generated/prisma/client.js';
import { SWAGGER_API_KEY } from '../../swagger/swagger-ui.js';
import {
  ListMessagesDto,
  QuoteMessageDto,
  SendBatchDto,
  SendMessageDto,
} from './messages.dto.js';
import { MessagesService } from './messages.service.js';

const ApiIdempotencyKey = () =>
  ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: false,
    description:
      'Optional. The same key with the same body returns the first response and creates nothing; with a different body it returns 422.',
  });

@ApiTags('Messages')
@ApiSecurity(SWAGGER_API_KEY)
@Controller('v1/messages')
export class MessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Post()
  @ApiOperation({ summary: 'Send one SMS' })
  @ApiIdempotencyKey()
  async sendOne(
    @CurrentTenant() tenant: Tenant,
    @Body() dto: SendMessageDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Res() res: Response,
  ) {
    const result = await this.messagesService.sendOne(
      tenant,
      dto,
      checkIdempotencyKey(idempotencyKey),
    );
    res.status(result.status).json(result);
  }

  @Post('batch')
  @ApiOperation({
    summary: 'Send up to 1,000 SMS; any invalid item rejects all',
  })
  @ApiIdempotencyKey()
  async sendBatch(
    @CurrentTenant() tenant: Tenant,
    @Body() dto: SendBatchDto,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Res() res: Response,
  ) {
    const result = await this.messagesService.sendBatch(
      tenant,
      dto,
      checkIdempotencyKey(idempotencyKey),
    );
    res.status(result.status).json(result);
  }

  @Post('quote')
  @ApiOperation({
    summary: 'Encoding, segments and price of a message; sends nothing',
  })
  async getQuote(@Body() dto: QuoteMessageDto, @Res() res: Response) {
    const result = await this.messagesService.getQuote(dto);
    res.status(result.status).json(result);
  }

  @Get()
  @ApiOperation({
    summary: 'List messages, newest first; filter by status, date, client_ref',
  })
  async list(
    @CurrentTenant() tenant: Tenant,
    @Query() dto: ListMessagesDto,
    @Res() res: Response,
  ) {
    const result = await this.messagesService.list(tenant, dto);
    res.status(result.status).json(result);
  }

  @Get(':uid')
  @ApiOperation({ summary: 'One message with its event history' })
  async findOne(
    @CurrentTenant() tenant: Tenant,
    @Param('uid') uid: string,
    @Res() res: Response,
  ) {
    const result = await this.messagesService.findOne(tenant, uid);
    res.status(result.status).json(result);
  }
}

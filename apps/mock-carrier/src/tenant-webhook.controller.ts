import {
  Body,
  Controller,
  HttpStatus,
  Logger,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

// share of webhooks answered with 503, so the gateway's retries can be seen
const FAIL_RATE = 0.2;

@Controller('tenant-webhook')
export class TenantWebhookController {
  private readonly logger = new Logger(TenantWebhookController.name);

  @Post()
  receive(@Body() body: Record<string, unknown>, @Res() res: Response) {
    if (Math.random() < FAIL_RATE) {
      this.logger.warn(
        `Webhook ${String(body.message_id)} -> 503 (on purpose)`,
      );
      res.status(HttpStatus.SERVICE_UNAVAILABLE).end();
      return;
    }
    this.logger.log(`Webhook ${JSON.stringify(body)} -> 200`);
    res.status(HttpStatus.OK).end();
  }
}

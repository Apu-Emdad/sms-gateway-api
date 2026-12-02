import { Body, Controller, Get, HttpStatus, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CarrierService } from './carrier.service.js';
import { SubmitDto } from './dto/submit.dto.js';

/**
 * Mock carrier endpoints
 *
 * Replies follow the task's carrier contract, not the API's Result shape:
 * 200 { carrier_id }, 400 { error }, or an empty 429 / 503.
 */
@Controller()
export class CarrierController {
  constructor(private readonly carrierService: CarrierService) {}

  @Get('health')
  health(@Res() res: Response) {
    res.status(HttpStatus.OK).json({ status: 'ok' });
  }

  @Post('submit')
  async submit(@Body() dto: SubmitDto, @Res() res: Response) {
    const reply = await this.carrierService.submit(dto);

    // timeout: close the connection without a response
    if ('noReply' in reply) {
      res.socket?.destroy();
      return;
    }

    if (reply.body) res.status(reply.status).json(reply.body);
    else res.status(reply.status).end();
  }
}

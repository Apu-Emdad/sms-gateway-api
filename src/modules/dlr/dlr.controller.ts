import {
  Body,
  Controller,
  HttpCode,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator.js';
import { DlrSignatureGuard, SIGNATURE_HEADER } from './dlr-signature.guard.js';
import { DlrService } from './dlr.service.js';
import { DlrDto } from './dto/dlr.dto.js';

// Called by the carrier, not by tenants: signed with DLR_SECRET instead of an API key
@ApiTags('Carrier')
@Public()
@UseGuards(DlrSignatureGuard)
@Controller('carrier')
export class DlrController {
  constructor(private readonly dlrService: DlrService) {}

  @Post('dlr')
  @HttpCode(200)
  @ApiOperation({ summary: 'Delivery receipt from the carrier' })
  @ApiHeader({
    name: SIGNATURE_HEADER,
    required: true,
    description: 'Hex HMAC-SHA256 of the raw body with DLR_SECRET',
  })
  async receive(@Body() dto: DlrDto, @Res() res: Response) {
    const result = await this.dlrService.receive(dto);
    res.status(result.status).json(result);
  }
}

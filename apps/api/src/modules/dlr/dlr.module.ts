import { Module } from '@nestjs/common';
import { DlrSignatureGuard } from './dlr-signature.guard.js';
import { DlrController } from './dlr.controller.js';
import { DlrService } from './dlr.service.js';

@Module({
  controllers: [DlrController],
  providers: [DlrService, DlrSignatureGuard],
})
export class DlrModule {}

import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CarrierController } from './carrier.controller.js';
import { validateCarrierEnv } from './carrier.env.js';
import { CarrierService } from './carrier.service.js';
import { DlrService } from './dlr.service.js';

// Root module of the mock carrier app. It shares nothing with the API's AppModule.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateCarrierEnv,
    }),
  ],
  controllers: [CarrierController],
  providers: [CarrierService, DlrService],
})
export class CarrierModule {}

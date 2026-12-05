import { Module } from '@nestjs/common';
import { StreamController } from './stream.controller.js';
import { StreamService } from './stream.service.js';

@Module({
  controllers: [StreamController],
  providers: [StreamService],
})
export class StreamModule {}

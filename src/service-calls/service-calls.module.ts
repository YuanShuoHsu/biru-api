import { Module } from '@nestjs/common';

import { ServiceCallsController } from './service-calls.controller.js';
import { ServiceCallsService } from './service-calls.service.js';

@Module({
  controllers: [ServiceCallsController],
  providers: [ServiceCallsService],
})
export class ServiceCallsModule {}

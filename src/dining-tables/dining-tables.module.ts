import { Module } from '@nestjs/common';

import { DiningTablesController } from './dining-tables.controller.js';
import { DiningTablesService } from './dining-tables.service.js';

@Module({
  controllers: [DiningTablesController],
  providers: [DiningTablesService],
})
export class DiningTablesModule {}

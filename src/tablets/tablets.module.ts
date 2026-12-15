import { Module } from '@nestjs/common';

import { TabletPairingsController } from './tablet-pairings.controller.js';
import { TabletsController } from './tablets.controller.js';
import { TabletsService } from './tablets.service.js';

@Module({
  controllers: [TabletPairingsController, TabletsController],
  providers: [TabletsService],
})
export class TabletsModule {}

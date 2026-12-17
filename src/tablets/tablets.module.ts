import { Module } from '@nestjs/common';

import { CurrentTabletController } from './current-tablet.controller.js';
import { TabletPairingsController } from './tablet-pairings.controller.js';
import { TabletsController } from './tablets.controller.js';
import { TabletsService } from './tablets.service.js';

@Module({
  controllers: [
    CurrentTabletController,
    TabletPairingsController,
    TabletsController,
  ],
  providers: [TabletsService],
  exports: [TabletsService],
})
export class TabletsModule {}

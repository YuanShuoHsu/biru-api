import { PickType } from '@nestjs/swagger';

import { CreateMenuSectionDto } from './create-menu-section.dto.js';

// 分類內容改在品牌目錄編輯；這裡只剩本店的出單設定
export class UpdateMenuSectionSettingsDto extends PickType(
  CreateMenuSectionDto,
  ['orderTicketPrinterId', 'kitchenStationId'] as const,
) {}

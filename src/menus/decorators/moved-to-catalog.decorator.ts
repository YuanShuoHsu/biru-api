import { applyDecorators } from '@nestjs/common';
import { ApiGoneResponse } from '@nestjs/swagger';

// 舊的菜單內容寫入端點：權限檢查照舊，通過後一律回 410 menuMovedToCatalog
export const MovedToCatalog = () =>
  applyDecorators(
    ApiGoneResponse({
      description: '菜單內容已改在品牌目錄編輯（menuMovedToCatalog）',
    }),
  );

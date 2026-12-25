import { ApiProperty } from '@nestjs/swagger';

import { LINE_PROVIDER_ID } from '../line-login.js';

const LINK_PROVIDERS = ['google', LINE_PROVIDER_ID] as const;

export class LinkProvidersResponseDto {
  @ApiProperty({
    description: 'line 只用來確認新客資格，不能登入；沒設定 LINE 時不回傳',
    enum: LINK_PROVIDERS,
    enumName: 'LinkProvider',
    isArray: true,
  })
  providers: (typeof LINK_PROVIDERS)[number][];
}

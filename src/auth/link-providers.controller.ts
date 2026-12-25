import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { LinkProvidersResponseDto } from './dto/link-providers-response.dto.js';
import { LINE_PROVIDER_ID, lineLoginEnabled } from './line-login.js';

@ApiTags('auth')
@Controller('users/me/link-providers')
export class LinkProvidersController {
  @Get()
  @ApiOperation({ summary: '會員可以連結的登入服務' })
  find(): LinkProvidersResponseDto {
    return {
      providers: ['google', ...(lineLoginEnabled() ? [LINE_PROVIDER_ID] : [])],
    };
  }
}

import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { I18nLang } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { languagesEnum } from '../db/schema/enums.js';

import { BannersService } from './banners.service.js';
import { PublicBannerResponseDto } from './dto/public-banner-response.dto.js';

@ApiTags('banners')
@Controller('banners')
export class BannersController {
  constructor(private readonly bannersService: BannersService) {}

  @Get('active')
  @AllowAnonymous()
  @ApiOperation({ summary: '取得前台輪播圖' })
  @ApiQuery({
    name: 'lang',
    enum: languagesEnum.enumValues,
    required: false,
    description: '未帶或不支援時依 x-lang、Accept-Language',
  })
  findAllActive(@I18nLang() lang: string): Promise<PublicBannerResponseDto[]> {
    return this.bannersService.findAllActive(toLanguage(lang));
  }
}

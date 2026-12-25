import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  CreatePromotionDto,
  UpdatePromotionDto,
} from './dto/create-promotion.dto.js';
import {
  PromotionListResponseDto,
  PromotionResponseDto,
} from './dto/promotion-response.dto.js';
import { PromotionsService } from './promotions.service.js';

@ApiTags('promotions')
@UseGuards(AdminGuard)
@Controller('promotions')
export class AdminPromotionsController {
  constructor(private readonly promotionsService: PromotionsService) {}

  @Post()
  @Audit('promotion', { response: true })
  @ApiOperation({ summary: '建立自動促銷' })
  create(@Body() dto: CreatePromotionDto): Promise<PromotionResponseDto> {
    return this.promotionsService.create(dto);
  }

  @Get()
  @ApiOperation({ summary: '查詢自動促銷列表' })
  @ApiOkResponse({ type: PromotionListResponseDto })
  findAll(): Promise<PromotionListResponseDto> {
    return this.promotionsService.findAll();
  }

  @Get(':promotionId')
  @ApiOperation({ summary: '查詢自動促銷' })
  findOne(
    @Param('promotionId') promotionId: string,
  ): Promise<PromotionResponseDto> {
    return this.promotionsService.findOne(promotionId);
  }

  @Patch(':promotionId')
  @Audit('promotion', { param: 'promotionId' })
  @ApiOperation({ summary: '更新自動促銷；已成立的訂單不受影響' })
  update(
    @Param('promotionId') promotionId: string,
    @Body() dto: UpdatePromotionDto,
  ): Promise<PromotionResponseDto> {
    return this.promotionsService.update(promotionId, dto);
  }

  @Delete(':promotionId')
  @Audit('promotion', { param: 'promotionId' })
  @ApiOperation({ summary: '刪除自動促銷；已成立的訂單不受影響' })
  remove(@Param('promotionId') promotionId: string): Promise<void> {
    return this.promotionsService.remove(promotionId);
  }
}

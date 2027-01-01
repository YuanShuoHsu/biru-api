import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsInt,
  IsOptional,
  Min,
} from 'class-validator';

import { CreateOrderRefundDto } from '../../ecpay/dto/order-refund.dto.js';

export class CreatePrepaidRefundDto extends OmitType(CreateOrderRefundDto, [
  'items',
] as const) {
  @ApiPropertyOptional({
    description: '要退哪幾組；省略時退這筆購買的每一組',
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsInt({ each: true })
  @Min(1, { each: true })
  setNumbers?: number[];
}

export class CreateMyPrepaidRefundDto extends PickType(CreatePrepaidRefundDto, [
  'setNumbers',
] as const) {}

export class PrepaidRefundPreviewQueryDto extends PickType(
  CreatePrepaidRefundDto,
  ['setNumbers'] as const,
) {
  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? undefined : [value].flat().map(Number),
  )
  declare setNumbers?: number[];
}

class PrepaidRefundableSetDto {
  @ApiProperty() setNumber: number;

  @ApiProperty({ description: '這一組現在能退的付費張數，0 表示不能退' })
  quantity: number;

  @ApiProperty({ description: '只退這一組時退給顧客的金額' })
  amount: number;
}

export class PrepaidRefundPreviewDto {
  @ApiProperty({
    description: '這筆購買的每一組，不受 setNumbers 影響；還沒發券時為空',
    type: [PrepaidRefundableSetDto],
  })
  sets: PrepaidRefundableSetDto[];

  @ApiProperty({ description: 'ISO 4217 幣別，例如 TWD' })
  currency: string;

  @ApiProperty({ description: '會退給顧客的總金額，不收手續費' })
  amount: number;

  @ApiProperty({
    description:
      '其中要由品牌自行退給顧客的金額：價金保管期已過，或是隔天取消訂單補發的券，款項已經撥給品牌',
  })
  manualAmount: number;

  @ApiProperty({
    description:
      '會退掉的券數；綠界發行不出券、改為退刷整筆款項時為 0，只看 amount',
  })
  quantity: number;

  @ApiProperty({
    description: '被還沒取餐的訂單保留、這次退不掉的券數',
  })
  reservedQuantity: number;

  @ApiProperty({ description: '會跟著失效的贈送券數' })
  voidedGiftQuantity: number;
}

export class MyPrepaidRefundDto {
  @ApiProperty({
    description: '這次退款的金額；綠界沒有回應、還不知道金額時為 null',
    nullable: true,
    type: Number,
  })
  amount: number | null;

  @ApiProperty({ description: '綠界還沒確認退款結果，系統會自動核對' })
  isPending: boolean;
}

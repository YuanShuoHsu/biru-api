import { ApiProperty, OmitType, PickType } from '@nestjs/swagger';

import {
  SalesReportResponseDto,
  SalesReportRowDto,
  SalesReportTotalsDto,
} from './sales-report.dto.js';

export class StoreSalesSummaryDto extends SalesReportTotalsDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  slug: string;

  @ApiProperty({
    description: '停業時間；停業的門市只有在區間內有銷售或退款時才會列出',
    type: Date,
    nullable: true,
  })
  closedAt: Date | null;

  @ApiProperty({ description: '區間內有計入訂單的天數（店家時區）' })
  salesDays: number;

  @ApiProperty({
    description: '平均每筆訂單的營收；沒有訂單時為 null',
    type: Number,
    nullable: true,
  })
  averageOrderValue: number | null;

  @ApiProperty({
    description:
      '淨額除以有銷售的天數，讓開幕時間或公休天數不同的門市可以互相比較；沒有訂單時為 null',
    type: Number,
    nullable: true,
  })
  dailyNet: number | null;

  @ApiProperty({
    description: '淨額占所有門市合計的比例（0–1）；合計不大於 0 時為 null',
    type: Number,
    nullable: true,
  })
  netShare: number | null;
}

export class StoreSalesAmountsDto extends OmitType(SalesReportRowDto, [
  'dislikes',
  'key',
  'likes',
  'name',
]) {}

export class StoreSalesCellDto extends StoreSalesAmountsDto {
  @ApiProperty()
  organizationId: string;
}

export class StoreSalesRowDto extends PickType(SalesReportRowDto, ['name']) {
  @ApiProperty({
    description:
      '同銷售報表的 key，但 menuItem 為品牌目錄品項 id（不在目錄的品項為門市的品項 id），各門市的同一品項才會在同一列',
  })
  key: string;

  @ApiProperty({
    description: '只列這一組有訂單或退款的門市',
    type: [StoreSalesCellDto],
  })
  stores: StoreSalesCellDto[];

  @ApiProperty({ description: '這一組所有門市的合計' })
  totals: StoreSalesAmountsDto;
}

export class StoreSalesReportResponseDto extends PickType(
  SalesReportResponseDto,
  ['groupBy', 'totals'],
) {
  @ApiProperty({
    description:
      '呼叫者可以看營收的門市，依淨額由大到小；即將開幕與停業的門市只有在區間內有銷售或退款時才會列出',
    type: [StoreSalesSummaryDto],
  })
  stores: StoreSalesSummaryDto[];

  @ApiProperty({
    description:
      '整份報表的列；day／hour 依 key 由小到大，其餘依所有門市的營收合計由大到小',
    type: [StoreSalesRowDto],
  })
  rows: StoreSalesRowDto[];
}

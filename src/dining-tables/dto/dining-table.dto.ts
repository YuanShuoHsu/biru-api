import { ApiProperty, PickType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';

import { DINE_IN_MAX_TABLE_COUNT } from '../../common/constants/dine-in.js';
import { IdsDto } from '../../common/dto/ids.dto.js';

const MAX_TABLES_PER_REQUEST = 100;
export const MAX_COMBINED_TABLES = 10;
const MAX_TABLE_SEATS = 50;

class DiningTablePartySizeDto extends IdsDto {
  @ApiProperty({ description: '至少幾人才排這張桌', example: 1 })
  @IsInt()
  @Min(1)
  @Max(MAX_TABLE_SEATS)
  minPartySize: number;

  @ApiProperty({
    description: '這張桌最多坐幾人，也用來算全店座位數',
    example: 4,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_TABLE_SEATS)
  maxPartySize: number;
}

export class CreateDiningTablesDto extends PickType(DiningTablePartySizeDto, [
  'maxPartySize',
  'minPartySize',
] as const) {
  @ApiProperty({
    description: '要新增的桌號，不必連續',
    example: [1, 2, 3],
    type: [Number],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TABLES_PER_REQUEST)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(DINE_IN_MAX_TABLE_COUNT, { each: true })
  tableNumbers: number[];
}

export class UpdateDiningTablesDto extends DiningTablePartySizeDto {}

export class CreateDiningTableCombinationDto {
  @ApiProperty({
    description: '可以併在一起坐的桌號',
    example: [1, 2],
    type: [Number],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(MAX_COMBINED_TABLES)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(DINE_IN_MAX_TABLE_COUNT, { each: true })
  tableNumbers: number[];
}

export class DiningTableDto {
  @ApiProperty() id: string;
  @ApiProperty() tableNumber: number;
  @ApiProperty() minPartySize: number;
  @ApiProperty() maxPartySize: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class DiningTableCombinationDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: [Number] }) tableNumbers: number[];
  @ApiProperty({ description: '併桌後最多坐幾人' }) maxPartySize: number;
}

export class DiningTablesResponseDto {
  @ApiProperty({ type: [DiningTableDto] })
  tables: DiningTableDto[];

  @ApiProperty({ type: [DiningTableCombinationDto] })
  combinations: DiningTableCombinationDto[];
}

export class DiningTableReservationDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true, type: String }) name: string | null;
  @ApiProperty() partySize: number;
  @ApiProperty() startAt: Date;
  @ApiProperty({ type: [Number] }) tableNumbers: number[];
}

export class DiningTableHasReservationsResponseDto {
  @ApiProperty() code: string;
  @ApiProperty() message: string;

  @ApiProperty({
    description: 'code 為 diningTableHasReservations 時才有',
    required: false,
    type: [DiningTableReservationDto],
  })
  reservations?: DiningTableReservationDto[];
}

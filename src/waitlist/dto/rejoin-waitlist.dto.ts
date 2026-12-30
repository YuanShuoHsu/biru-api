import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsString } from 'class-validator';

import { WaitlistTicketResponseDto } from './waitlist-response.dto.js';

export class RejoinWaitlistDto {
  @ApiProperty({
    description:
      '這支手機持有的號碼牌，或在平板上點選的號碼牌；已登入會員自己取的號碼牌不必帶也會報到',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  ticketIds: string[];
}

export class RejoinWaitlistResponseDto {
  @ApiProperty({
    description: '重新排隊的號碼牌，沒有可以報到的為 null',
    nullable: true,
    type: WaitlistTicketResponseDto,
  })
  ticket: WaitlistTicketResponseDto | null;
}

export class NoShowWaitlistTicketDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '取號時間' }) createdAt: Date;
  @ApiProperty() partySize: number;
  @ApiProperty({ description: '電話末 3 碼', example: '678' })
  phoneSuffix: string;
  @ApiProperty({ example: 'A012' }) ticketNumber: string;
}

import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsString } from 'class-validator';

import { WaitlistTicketResponseDto } from './waitlist-response.dto.js';

export class SeatWaitlistTicketsDto {
  @ApiProperty({
    description: '這支手機持有的號碼牌；已登入會員自己取的號碼牌不必帶也會入座',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  ticketIds: string[];
}

export class SeatWaitlistTicketsResponseDto {
  @ApiProperty({ type: [WaitlistTicketResponseDto] })
  tickets: WaitlistTicketResponseDto[];
}

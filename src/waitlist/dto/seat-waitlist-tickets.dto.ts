import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsString } from 'class-validator';

import { NoShowWaitlistTicketDto } from './rejoin-waitlist.dto.js';
import { WaitlistTicketResponseDto } from './waitlist-response.dto.js';

export class WaitlistTicketMemberDto {
  @ApiProperty({ nullable: true, type: String }) image: string | null;
  @ApiProperty({ description: '遮蔽後的會員名稱', example: '許*碩' })
  name: string;
}

export class CalledWaitlistTicketDto extends NoShowWaitlistTicketDto {
  @ApiProperty({
    description: '登入取號的會員，沒有登入為 null',
    nullable: true,
    type: WaitlistTicketMemberDto,
  })
  member: WaitlistTicketMemberDto | null;
}

export class SeatWaitlistTicketsDto {
  @ApiProperty({
    description:
      '這支手機持有的號碼牌，或在平板上點選的號碼牌；已登入會員自己取的號碼牌不必帶也會入座',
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

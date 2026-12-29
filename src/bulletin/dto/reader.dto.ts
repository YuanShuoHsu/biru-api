import { ApiProperty } from '@nestjs/swagger';

import { IsInt, Max, Min } from 'class-validator';

export class MarkReadDto {
  @ApiProperty({
    description: '畫面上看到的版本；與目前版本不同時回 409，請重新載入再確認',
  })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  version: number;
}

class StaffReaderDto {
  @ApiProperty() name: string;
  @ApiProperty() email: string;
  @ApiProperty({ nullable: true, type: Date }) readAt: Date | null;
}

export class StaffReadersDto {
  @ApiProperty({
    type: [StaffReaderDto],
    description: '已看過的人，包含看過之後離職的員工',
  })
  read: StaffReaderDto[];

  @ApiProperty({
    type: [StaffReaderDto],
    description: '還沒看的在職員工',
  })
  unread: StaffReaderDto[];
}

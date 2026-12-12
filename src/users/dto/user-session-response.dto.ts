import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

class UserSessionResponseDto {
  @ApiProperty() id: string;
  @ApiPropertyOptional({ nullable: true }) ipAddress: string | null;
  @ApiPropertyOptional({ nullable: true }) userAgent: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() expiresAt: Date;
  @ApiPropertyOptional({
    nullable: true,
    description:
      '平台管理員模擬登入建立的 session 才有；模擬者帳號被刪除後為 null',
  })
  impersonatorName: string | null;
  @ApiPropertyOptional({ nullable: true }) impersonatorEmail: string | null;
}

export class UserSessionListResponseDto {
  @ApiProperty({ type: [UserSessionResponseDto] })
  data: UserSessionResponseDto[];
  @ApiProperty() total: number;
}

import { IsOptional, IsString } from 'class-validator';

export class JoinTabletDto {
  @IsString()
  tabletId: string;

  @IsOptional()
  @IsString()
  accessToken?: string;
}

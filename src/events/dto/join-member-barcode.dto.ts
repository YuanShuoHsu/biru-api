import { IsString } from 'class-validator';

export class JoinMemberBarcodeDto {
  @IsString()
  userId: string;
}

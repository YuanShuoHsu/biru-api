import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

import { trim } from '../../common/utils/trim.js';
import {
  leaderboardDisplayEnum,
  moderationStatusEnum,
  type LeaderboardDisplay,
  type ModerationStatus,
} from '../../db/schema/users.js';
import { UNPRINTABLE } from '../../shared-carts/dto/shared-cart.dto.js';

export const LEADERBOARD_NICKNAME_MAX_LENGTH = 12;

export class UpdateLeaderboardProfileDto {
  @ApiPropertyOptional({
    enum: leaderboardDisplayEnum.enumValues,
    enumName: 'LeaderboardDisplay',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(leaderboardDisplayEnum.enumValues)
  display?: LeaderboardDisplay;

  @ApiPropertyOptional({
    description: '變更後要重新審核；不能含店家相關的保留字',
    maxLength: LEADERBOARD_NICKNAME_MAX_LENGTH,
  })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString({ message: i18nValidationMessage('validation.isString') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.isNotEmpty') })
  @MaxLength(LEADERBOARD_NICKNAME_MAX_LENGTH, {
    message: i18nValidationMessage('validation.maxLength'),
  })
  @Matches(new RegExp(`^[^${UNPRINTABLE}]*$`, 'u'), {
    message: i18nValidationMessage('validation.printableText'),
  })
  nickname?: string;

  @ApiPropertyOptional({ description: 'nickname 時顯示會員頭像，否則通用頭像' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  memberAvatar?: boolean;

  @ApiPropertyOptional({
    description: '變更後不是 anonymous 時必須為 true：會員已看過公開內容並同意',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  consent?: boolean;
}

export class LeaderboardIdentityDto {
  @ApiProperty({
    enum: leaderboardDisplayEnum.enumValues,
    enumName: 'LeaderboardDisplay',
  })
  display: LeaderboardDisplay;
  @ApiProperty({ nullable: true, type: String })
  name: string | null;
  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;
}

export class LeaderboardProfileDto {
  @ApiProperty({
    enum: leaderboardDisplayEnum.enumValues,
    enumName: 'LeaderboardDisplay',
  })
  display: LeaderboardDisplay;
  @ApiProperty({ nullable: true, type: String })
  nickname: string | null;
  memberAvatar: boolean;
  @ApiProperty({ nullable: true, type: Date })
  consentAt: Date | null;
  @ApiProperty({
    enum: moderationStatusEnum.enumValues,
    enumName: 'ModerationStatus',
  })
  nameModerationStatus: ModerationStatus;
  @ApiProperty({
    enum: moderationStatusEnum.enumValues,
    enumName: 'ModerationStatus',
  })
  nicknameModerationStatus: ModerationStatus;
  @ApiProperty({ description: 'display 為 name 時公開的遮罩名稱' })
  maskedName: string;
  @ApiProperty({ description: '排行榜目前公開的樣子：審核通過前一律匿名' })
  shown: LeaderboardIdentityDto;
}

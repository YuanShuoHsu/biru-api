import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { NameModerationService } from '../users/name-moderation.service.js';

import type {
  LeaderboardProfileDto,
  UpdateLeaderboardProfileDto,
} from './dto/leaderboard-profile.dto.js';
import { badRequestError } from './leaderboard-errors.js';
import {
  isReservedNickname,
  leaderboardIdentityColumns,
  maskName,
  publicIdentity,
} from './leaderboard-identity.js';

@Injectable()
export class LeaderboardProfileService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorageService: ImageStorageService,
    private readonly nameModerationService: NameModerationService,
  ) {}

  async get(userId: string): Promise<LeaderboardProfileDto> {
    const row = await this.find(userId);
    return {
      display: row.leaderboardDisplay,
      nickname: row.leaderboardNickname,
      memberAvatar: row.leaderboardNicknameMemberAvatar,
      consentAt: row.leaderboardConsentAt,
      nameModerationStatus: row.nameModerationStatus,
      nicknameModerationStatus: row.leaderboardNicknameModerationStatus,
      maskedName: maskName(row.name),
      shown: publicIdentity({
        ...row,
        image: this.imageStorageService.publicMemberImage(row.image),
      }),
    };
  }

  async update(
    userId: string,
    { display, nickname, memberAvatar, consent }: UpdateLeaderboardProfileDto,
  ): Promise<LeaderboardProfileDto> {
    const current = await this.find(userId);
    const nextDisplay = display ?? current.leaderboardDisplay;

    if (nickname !== undefined && isReservedNickname(nickname))
      throw badRequestError('leaderboardNicknameReserved');
    if (
      nextDisplay === 'nickname' &&
      !(nickname ?? current.leaderboardNickname)
    )
      throw badRequestError('leaderboardNicknameRequired');
    if (nextDisplay !== 'anonymous' && consent !== true)
      throw badRequestError('leaderboardConsentRequired');
    const nicknameChanged =
      nickname !== undefined && nickname !== current.leaderboardNickname;

    await this.db
      .update(user)
      .set({
        leaderboardDisplay: nextDisplay,
        ...(nextDisplay !== 'anonymous' && {
          leaderboardConsentAt: new Date(),
        }),
        ...(memberAvatar !== undefined && {
          leaderboardNicknameMemberAvatar: memberAvatar,
        }),
        ...(nicknameChanged && {
          leaderboardNickname: nickname,
          leaderboardNicknameModerationStatus: 'pending' as const,
        }),
      })
      .where(eq(user.id, userId));

    if (nicknameChanged)
      await this.nameModerationService.moderateField(
        userId,
        'nickname',
        nickname,
      );

    return this.get(userId);
  }

  private async find(userId: string) {
    const [row] = await this.db
      .select({
        ...leaderboardIdentityColumns,
        leaderboardConsentAt: user.leaderboardConsentAt,
      })
      .from(user)
      .where(eq(user.id, userId));
    if (!row) throw new NotFoundException();
    return row;
  }
}

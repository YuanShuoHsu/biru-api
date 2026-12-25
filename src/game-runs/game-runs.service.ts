import { randomUUID } from 'crypto';

import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, lte } from 'drizzle-orm';

import { gameRun } from '../db/schema/game-runs.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { badRequestError } from '../leaderboards/leaderboard-errors.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';

import type { GameRunDto } from './dto/game-run.dto.js';
import { GAME_RUN_TTL_MS, minimumDurationMs } from './game-rules.js';

@Injectable()
export class GameRunsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly leaderboardsService: LeaderboardsService,
  ) {}

  async start(userId: string): Promise<GameRunDto> {
    const id = randomUUID();
    await this.db.insert(gameRun).values({ id, startedAt: new Date(), userId });

    return { id };
  }

  async submit(id: string, userId: string, score: number): Promise<void> {
    const submittedAt = new Date();
    const now = submittedAt.getTime();
    const [submitted] = await this.db
      .update(gameRun)
      .set({ score, submittedAt })
      .where(
        and(
          eq(gameRun.id, id),
          eq(gameRun.userId, userId),
          isNull(gameRun.submittedAt),
          gt(gameRun.startedAt, new Date(now - GAME_RUN_TTL_MS)),
          lte(gameRun.startedAt, new Date(now - minimumDurationMs(score))),
        ),
      )
      .returning({ id: gameRun.id });
    if (!submitted) throw badRequestError('gameRunRejected');

    this.leaderboardsService.forget('game');
  }
}

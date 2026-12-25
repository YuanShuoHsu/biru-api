import { hours, seconds } from '@nestjs/throttler';

// 和 biru 的 components/Game/Runner/engine.ts 一致，改計分速度時兩邊要一起改
export const GAME_SCORE_PER_SECOND = 10;

export const GAME_RUN_TTL_MS = hours(1);

// 開局的請求可能比送出成績的請求慢，後端看到的經過時間會比實際短
export const GAME_LATENCY_GRACE_MS = seconds(5);

export const MAX_GAME_SCORE =
  (GAME_RUN_TTL_MS / seconds(1)) * GAME_SCORE_PER_SECOND;

export const minimumDurationMs = (score: number) =>
  (score / GAME_SCORE_PER_SECOND) * seconds(1) - GAME_LATENCY_GRACE_MS;

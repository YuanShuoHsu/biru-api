import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  LeaderboardQueryDto,
  MyLeaderboardQueryDto,
} from './leaderboard-query.dto.js';

const errorsOf = async (query: Record<string, string>) =>
  (await validate(plainToInstance(LeaderboardQueryDto, query))).map(
    ({ property }) => property,
  );

describe('LeaderboardQueryDto', () => {
  it('門市榜必須帶 organizationSlug，品牌榜不用', async () => {
    expect(await errorsOf({ board: 'spending', scope: 'store' })).toEqual([
      'organizationSlug',
    ]);
    expect(await errorsOf({ board: 'visits', scope: 'brand' })).toEqual([]);
  });

  it('period 只接受 YYYY-MM 或 all', async () => {
    const base = { board: 'spending', scope: 'brand' };
    expect(await errorsOf({ ...base, period: 'all' })).toEqual([]);
    expect(await errorsOf({ ...base, period: '2026-12' })).toEqual([]);
    expect(await errorsOf({ ...base, period: '2026-13' })).toEqual(['period']);
    expect(await errorsOf({ ...base, period: '2026-12all' })).toEqual([
      'period',
    ]);
    expect(await errorsOf({ ...base, board: 'game' })).toEqual([]);
    expect(await errorsOf({ ...base, board: 'points' })).toEqual(['board']);
  });

  it('我的名次不收 board 與分頁', async () => {
    const errors = await validate(
      plainToInstance(MyLeaderboardQueryDto, { scope: 'store' }),
    );
    expect(errors.map(({ property }) => property)).toEqual([
      'organizationSlug',
    ]);
  });
});

import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

import { UpdateCustomerRewardSettingDto } from './customer-reward-setting.dto.js';

const pathsOf = (errors: ValidationError[], parent = ''): string[] =>
  errors.flatMap(({ children, property }) =>
    children?.length
      ? pathsOf(children, `${parent}${property}.`)
      : `${parent}${property}`,
  );

const errorsOf = async (body: object) =>
  pathsOf(
    await validate(
      plainToInstance(UpdateCustomerRewardSettingDto, {
        milestoneNoticeRemaining: 10,
        leaderboardRewards: [],
        milestoneRewards: [],
        ...body,
      }),
      { forbidNonWhitelisted: true, whitelist: true },
    ),
  );

describe('UpdateCustomerRewardSettingDto', () => {
  it('接受點數與優惠券兩種獎勵', async () => {
    await expect(
      errorsOf({
        leaderboardRewards: [
          { board: 'spending', maxRank: 1, type: 'points', points: 100 },
          { board: 'visits', maxRank: 1, type: 'coupon', couponId: 'c' },
        ],
        milestoneRewards: [{ serial: 1000, type: 'points', points: 1 }],
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    ['點數獎勵沒填點數', { type: 'points' }, 'points'],
    ['點數不是正整數', { type: 'points', points: 0 }, 'points'],
    ['優惠券獎勵沒選券', { type: 'coupon', points: 5 }, 'couponId'],
  ])('擋下%s', async (_, prize, field) => {
    await expect(
      errorsOf({ milestoneRewards: [{ serial: 10, ...prize }] }),
    ).resolves.toEqual([`milestoneRewards.0.${field}`]);
  });

  it('遊戲榜不能設獎勵', async () => {
    await expect(
      errorsOf({
        leaderboardRewards: [
          { board: 'game', maxRank: 1, type: 'points', points: 100 },
        ],
      }),
    ).resolves.toEqual(['leaderboardRewards.0.board']);
  });

  it('擋下重複的名次、重複或不是 10 的次方的里程碑', async () => {
    const reward = { type: 'points', points: 1 };
    const top = { ...reward, board: 'spending', maxRank: 3 };
    await expect(
      errorsOf({
        leaderboardRewards: [top, top],
        milestoneRewards: [
          { ...reward, serial: 10 },
          { ...reward, serial: 10 },
        ],
      }),
    ).resolves.toEqual(['leaderboardRewards', 'milestoneRewards']);
    await expect(
      errorsOf({ milestoneRewards: [{ ...reward, serial: 50 }] }),
    ).resolves.toEqual(['milestoneRewards.0.serial']);
  });
});

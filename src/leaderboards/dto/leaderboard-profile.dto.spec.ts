import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateLeaderboardProfileDto } from './leaderboard-profile.dto.js';

const pipeOptions = { forbidNonWhitelisted: true, whitelist: true };

const errorsOf = async (body: object) => {
  const instance = plainToInstance(UpdateLeaderboardProfileDto, body);
  return {
    errors: (await validate(instance, pipeOptions)).map(
      ({ property }) => property,
    ),
    instance,
  };
};

describe('UpdateLeaderboardProfileDto', () => {
  it('去掉暱稱前後空白', async () => {
    await expect(
      errorsOf({ display: 'nickname', nickname: ' 咖啡貓 ', consent: true }),
    ).resolves.toEqual({
      errors: [],
      instance: { display: 'nickname', nickname: '咖啡貓', consent: true },
    });
  });

  it.each(['あ'.repeat(12), '😀'.repeat(12)])(
    '接受 12 字的暱稱 %s',
    async (nickname) => {
      expect((await errorsOf({ nickname })).errors).toEqual([]);
    },
  );

  it.each([
    ['blank', '   '],
    ['null', null],
    ['13 characters', 'あ'.repeat(13)],
    ['multi-line', '咖啡\n貓'],
    ['zero-width', '咖​啡'],
  ])('擋下 %s 暱稱', async (_, nickname) => {
    expect((await errorsOf({ nickname })).errors).toEqual(['nickname']);
  });

  it.each([
    ['display', 'serial'],
    ['display', null],
    ['memberAvatar', 'yes'],
    ['consent', null],
  ])('擋下 %s 為 %j', async (field, value) => {
    expect((await errorsOf({ [field]: value })).errors).toEqual([field]);
  });
});

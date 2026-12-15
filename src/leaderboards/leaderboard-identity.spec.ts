import {
  isReservedNickname,
  maskName,
  publicIdentity,
  type LeaderboardIdentityRow,
} from './leaderboard-identity.js';

describe('maskName', () => {
  it.each([
    ['許碩', '許*'],
    ['許元碩', '許*碩'],
    ['歐陽元碩', '歐*碩'],
    ['許', '許*'],
    [' Amy Lee ', 'A*e'],
    ['😀😃😄', '😀*😄'],
    ['\u202e許元碩\u202c', '許*碩'],
    ['\u200b許元碩\u200b', '許*碩'],
  ])('%j 遮成 %j', (name, masked) => {
    expect(maskName(name)).toBe(masked);
  });
});

describe('isReservedNickname', () => {
  it.each([
    '碧露粉絲',
    'BIRU',
    'ｂｉｒｕ小編',
    'b i r u',
    '官方帳號',
    '店長推薦',
    '店长',
    '客服',
    '管理員',
    'B.i.r.u',
    'b_i_r_u',
    '★官★方★',
    'Super Admin',
    'super_admin',
    'admin123',
    'Staff',
  ])('擋下 %j', (nickname) => {
    expect(isReservedNickname(nickname)).toBe(true);
  });

  it.each(['咖啡貓', 'Amy', '小碧', 'Badminton', 'Staffordshire'])(
    '接受 %j',
    (nickname) => {
      expect(isReservedNickname(nickname)).toBe(false);
    },
  );
});

describe('publicIdentity', () => {
  const row = (
    overrides: Partial<LeaderboardIdentityRow>,
  ): LeaderboardIdentityRow => ({
    name: '許元碩',
    image: 'https://example.com/a.png',
    leaderboardDisplay: 'anonymous',
    leaderboardNickname: '咖啡貓',
    leaderboardNicknameMemberAvatar: false,
    leaderboardNicknameModerationStatus: 'passed',
    nameModerationStatus: 'passed',
    ...overrides,
  });
  const anonymous = { display: 'anonymous', name: null, imageUrl: null };

  it('名稱審核通過才顯示遮罩名稱與會員頭像', () => {
    expect(publicIdentity(row({ leaderboardDisplay: 'name' }))).toEqual({
      display: 'name',
      name: '許*碩',
      imageUrl: 'https://example.com/a.png',
    });
    for (const nameModerationStatus of ['pending', 'rejected'] as const)
      expect(
        publicIdentity(
          row({ leaderboardDisplay: 'name', nameModerationStatus }),
        ),
      ).toEqual(anonymous);
  });

  it('暱稱審核通過才顯示暱稱，頭像依選擇', () => {
    expect(publicIdentity(row({ leaderboardDisplay: 'nickname' }))).toEqual({
      display: 'nickname',
      name: '咖啡貓',
      imageUrl: null,
    });
    expect(
      publicIdentity(
        row({
          leaderboardDisplay: 'nickname',
          leaderboardNicknameMemberAvatar: true,
        }),
      ),
    ).toMatchObject({ imageUrl: 'https://example.com/a.png' });
    for (const leaderboardNicknameModerationStatus of [
      'pending',
      'rejected',
    ] as const)
      expect(
        publicIdentity(
          row({
            leaderboardDisplay: 'nickname',
            leaderboardNicknameModerationStatus,
          }),
        ),
      ).toEqual(anonymous);
  });

  it('匿名不帶名稱與頭像', () => {
    expect(publicIdentity(row({}))).toEqual(anonymous);
  });
});

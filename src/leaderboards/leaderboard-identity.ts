import { sql } from 'drizzle-orm';

import { user, type User } from '../db/schema/users.js';

const RESERVED_NICKNAME_WORDS = [
  '碧露',
  'biru',
  '官方',
  'official',
  '店長',
  '店长',
  '店員',
  '店员',
  '客服',
  '管理員',
  '管理员',
  'admin',
  'staff',
];

export const isReservedNickname = (nickname: string) => {
  const normalized = nickname
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s/gu, '');
  return RESERVED_NICKNAME_WORDS.some((word) => normalized.includes(word));
};

export const maskName = (name: string) => {
  const characters = Array.from(name.trim());
  return characters.length > 2
    ? `${characters[0]}*${characters.at(-1)}`
    : `${characters[0] ?? ''}*`;
};

// 會員頭像只有存在 Storage 或 Google 的 https 網址能公開；data URL 只能經平台管理員的 /api/users/:id/image 取得，會洩漏會員 id
export const leaderboardIdentityColumns = {
  name: user.name,
  image: sql<
    string | null
  >`CASE WHEN starts_with(${user.image}, 'https://') THEN ${user.image} END`,
  leaderboardDisplay: user.leaderboardDisplay,
  leaderboardNickname: user.leaderboardNickname,
  leaderboardNicknameMemberAvatar: user.leaderboardNicknameMemberAvatar,
  leaderboardNicknameModerationStatus: user.leaderboardNicknameModerationStatus,
  nameModerationStatus: user.nameModerationStatus,
};

export type LeaderboardIdentityRow = Pick<
  User,
  | 'name'
  | 'leaderboardDisplay'
  | 'leaderboardNickname'
  | 'leaderboardNicknameMemberAvatar'
  | 'leaderboardNicknameModerationStatus'
  | 'nameModerationStatus'
> & { image: string | null };

export const ANONYMOUS_IDENTITY = {
  display: 'anonymous',
  name: null,
  imageUrl: null,
} as const;

export const publicIdentity = (row: LeaderboardIdentityRow) => {
  if (
    row.leaderboardDisplay === 'name' &&
    row.nameModerationStatus === 'passed'
  )
    return {
      display: 'name' as const,
      name: maskName(row.name),
      imageUrl: row.image,
    };
  if (
    row.leaderboardDisplay === 'nickname' &&
    row.leaderboardNicknameModerationStatus === 'passed' &&
    row.leaderboardNickname
  )
    return {
      display: 'nickname' as const,
      name: row.leaderboardNickname,
      imageUrl: row.leaderboardNicknameMemberAvatar ? row.image : null,
    };
  return ANONYMOUS_IDENTITY;
};

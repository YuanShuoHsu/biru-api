import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Journal = { entries: { tag: string }[] };

// drizzle 的 migrator 只照 meta/_journal.json 套用，複製到這個 migration 之前為止的部分，
// 先在舊 schema 上建資料，之後再對 ./drizzle 跑 migrate 套用剩下的
export const migrationsBefore = (tag: string): string =>
  copyMigrations(tag, (entries, index) => entries.slice(0, index));

// 要用現在的 service 讀套用前的資料時，後面 migration 加的欄位也得先存在，所以只跳過這一個，
// 之後直接執行它的 SQL（migrator 會跳過比最後一筆舊的 migration）
export const migrationsWithout = (tag: string): string =>
  copyMigrations(tag, (entries, index) => entries.toSpliced(index, 1));

const copyMigrations = (
  tag: string,
  pick: (entries: Journal['entries'], index: number) => Journal['entries'],
): string => {
  const journal = JSON.parse(
    readFileSync('./drizzle/meta/_journal.json', 'utf8'),
  ) as Journal;
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  if (index < 0) throw new Error(`Unknown migration ${tag}`);

  const folder = mkdtempSync(join(tmpdir(), 'drizzle-'));
  mkdirSync(join(folder, 'meta'));
  const entries = pick(journal.entries, index);
  for (const entry of entries)
    copyFileSync(
      join('./drizzle', `${entry.tag}.sql`),
      join(folder, `${entry.tag}.sql`),
    );
  writeFileSync(
    join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );

  return folder;
};

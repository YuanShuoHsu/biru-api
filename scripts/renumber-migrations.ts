import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// 在分支上 git merge --no-commit origin/develop 之後、commit 之前執行：
// 把本分支的 migration 接到 develop 最後一個之後，develop 既有的 migration 一律不動。
// 只用 Node 內建模組，不必安裝套件，也不執行分支裡的程式。

type JournalEntry = { idx: number; when: number; tag: string };
type Journal = { entries: JournalEntry[] };
type Json = Record<string, unknown>;
type Snapshot = Json & { id: string };

const JOURNAL = 'drizzle/meta/_journal.json';

const git = (...args: string[]): string =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 2 ** 28 });

const diffPaths = (...args: string[]): string[] =>
  git('diff', '--name-only', '-z', ...args)
    .split('\0')
    .filter(Boolean);

const readJson = <T>(ref: string, path: string): T =>
  JSON.parse(git('show', `${ref}:${path}`)) as T;

const stage = (path: string, content: string): void => {
  writeFileSync(path, content);
  git('add', '--', path);
};

const number = (idx: number): string => String(idx).padStart(4, '0');

const sqlPath = (tag: string): string => `drizzle/${tag}.sql`;

const snapshotPath = (idx: number): string =>
  `drizzle/meta/${number(idx)}_snapshot.json`;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// 三方合併：只有一邊改的取改過的那邊，同一處兩邊改成不同的值就記為衝突
const mergeValue = (
  base: unknown,
  branch: unknown,
  develop: unknown,
  path: string[],
  conflicts: string[],
): unknown => {
  if (isDeepStrictEqual(branch, base) || isDeepStrictEqual(branch, develop))
    return develop;
  if (isDeepStrictEqual(develop, base)) return branch;
  if (!isObject(branch) || !isObject(develop)) {
    conflicts.push(path.join(' > '));
    return develop;
  }

  const keys = new Set([...Object.keys(develop), ...Object.keys(branch)]);
  return Object.fromEntries(
    [...keys]
      .map((key) => [
        key,
        mergeValue(
          isObject(base) ? base[key] : undefined,
          branch[key],
          develop[key],
          [...path, key],
          conflicts,
        ),
      ])
      .filter(([, value]) => value !== undefined),
  ) as Json;
};

const mergeSnapshot = (
  base: Snapshot,
  branch: Snapshot,
  previous: Snapshot,
): Snapshot => {
  const identity = { id: branch.id, prevId: previous.id, _meta: branch._meta };
  const conflicts: string[] = [];
  const merged = mergeValue(
    { ...base, ...identity },
    { ...branch, ...identity },
    { ...previous, ...identity },
    [],
    conflicts,
  ) as Snapshot;

  if (conflicts.length)
    throw new Error(
      `This branch and develop change the same schema objects differently; take develop's drizzle/ and run "pnpm drizzle-kit generate" instead:\n${conflicts.join('\n')}`,
    );
  return merged;
};

const main = (): void => {
  process.chdir(git('rev-parse', '--show-toplevel').trim());

  try {
    git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD');
  } catch {
    throw new Error(
      'No merge in progress; run "git merge --no-commit origin/develop" first',
    );
  }

  const forkPoint = git('merge-base', 'HEAD', 'MERGE_HEAD').trim();
  const rewritten = diffPaths(
    '--no-renames',
    '--diff-filter=a',
    forkPoint,
    'HEAD',
    '--',
    'drizzle',
  ).filter((path) => path !== JOURNAL);
  if (rewritten.length)
    throw new Error(
      `This branch changes migrations that develop already has:\n${rewritten.join('\n')}`,
    );

  const journal = readJson<Journal>('MERGE_HEAD', JOURNAL);
  const forkTags = new Set(
    readJson<Journal>(forkPoint, JOURNAL).entries.map(({ tag }) => tag),
  );
  const own = readJson<Journal>('HEAD', JOURNAL).entries.filter(
    ({ tag }) => !forkTags.has(tag),
  );
  const incoming = new Map(
    journal.entries
      .filter(({ tag }) => !forkTags.has(tag))
      .map(({ tag }) => [git('show', `MERGE_HEAD:${sqlPath(tag)}`), tag]),
  );

  let previous = readJson<Snapshot>(
    'MERGE_HEAD',
    snapshotPath(journal.entries.length - 1),
  );
  const migrations = own.map((entry) => {
    const sql = git('show', `HEAD:${sqlPath(entry.tag)}`);
    const merged = incoming.get(sql);
    if (merged)
      throw new Error(`${entry.tag} is already in develop as ${merged}`);

    const idx = journal.entries.length;
    const tag = entry.tag.replace(/^\d+/, number(idx));
    const last = journal.entries[idx - 1];
    // migrator 只套用 when 比資料庫最後一筆大的 migration，較小的會被跳過而沒有任何訊息
    const when = Math.max(entry.when, last.when + 1);
    journal.entries.push({ ...entry, idx, when, tag });

    previous = mergeSnapshot(
      readJson('HEAD', snapshotPath(entry.idx - 1)),
      readJson('HEAD', snapshotPath(entry.idx)),
      previous,
    );
    return { from: entry, idx, tag, sql, snapshot: previous };
  });

  // 上面任何檢查失敗都還沒動到檔案，從這裡開始才寫入
  if (own.length)
    git(
      'rm',
      '-qf',
      '--ignore-unmatch',
      '--',
      ...own.flatMap(({ tag, idx }) => [sqlPath(tag), snapshotPath(idx)]),
    );
  git('checkout', 'MERGE_HEAD', '--', 'drizzle');

  for (const { idx, tag, sql, snapshot } of migrations) {
    stage(sqlPath(tag), sql);
    // 與 drizzle-kit 寫出的格式相同
    stage(snapshotPath(idx), JSON.stringify(snapshot, null, 2));
  }
  if (migrations.length) stage(JOURNAL, JSON.stringify(journal, null, 2));

  const unmerged = new Set(diffPaths('--diff-filter=U'));
  const changed = diffPaths(
    '--diff-filter=d',
    `${forkPoint}..HEAD`,
    '--',
    ':!drizzle/meta',
  );
  for (const { from, tag, idx } of migrations) {
    console.log(`${from.tag} -> ${tag}`);
    if (from.tag === tag) continue;

    for (const path of changed) {
      let content: string;
      try {
        content = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      const updated = content.replace(
        new RegExp(`\\b${from.tag}\\b`, 'g'),
        tag,
      );
      if (updated !== content) {
        writeFileSync(path, updated);
        if (!unmerged.has(path)) git('add', '--', path);
        console.log(`  updated ${path}`);
      }
      if (new RegExp(`\\b${number(from.idx)}\\b`).test(updated))
        console.log(`  check ${path}: it mentions ${number(from.idx)}`);
    }
    console.log(
      `  the PR description may still say ${number(from.idx)}; it is now ${number(idx)}`,
    );
  }

  const left = diffPaths('--diff-filter=U');
  console.log(
    left.length
      ? `Resolve these conflicts, then commit:\n${left.join('\n')}`
      : 'No conflicts left; run the checks, then commit.',
  );
};

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

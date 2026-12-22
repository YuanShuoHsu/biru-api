import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const SCRIPT = resolve('scripts/renumber-migrations.ts');

type Tables = Record<string, Record<string, string>>;

describe('renumber-migrations', () => {
  let repo: string;

  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const read = (path: string) => readFileSync(join(repo, path), 'utf8');
  const readJson = <T>(path: string) => JSON.parse(read(path)) as T;
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-qm', 'change');
  };
  const journal = () =>
    readJson<{ entries: { idx: number; when: number; tag: string }[] }>(
      'drizzle/meta/_journal.json',
    );
  const snapshot = (idx: number) =>
    readJson<{ id: string; prevId: string; tables: Tables }>(
      `drizzle/meta/000${idx}_snapshot.json`,
    );

  const addMigration = (name: string, when: number, tables: Tables) => {
    const path = 'drizzle/meta/_journal.json';
    const entries = existsSync(join(repo, path)) ? journal().entries : [];
    const idx = entries.length;
    const tag = `000${idx}_${name}`;
    write(path, JSON.stringify({ entries: [...entries, { idx, when, tag }] }));
    write(`drizzle/${tag}.sql`, `-- ${name}`);
    write(
      `drizzle/meta/000${idx}_snapshot.json`,
      JSON.stringify({
        id: name,
        prevId: idx ? snapshot(idx - 1).id : '',
        tables,
        _meta: {},
      }),
    );
  };

  const mergeAndRenumber = () => {
    spawnSync('git', ['merge', '--no-commit', 'develop'], { cwd: repo });
    return spawnSync(process.execPath, [SCRIPT], {
      cwd: repo,
      encoding: 'utf8',
    });
  };

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'renumber-'));
    git('init', '-qb', 'develop');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.com');
    addMigration('init', 100, { user: { id: 'text' }, order: { id: 'text' } });
    commit();
    git('checkout', '-qb', 'feature');
  });

  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('把分支的 migration 依序接到 develop 之後，develop 的不動', () => {
    addMigration('age', 200, {
      user: { id: 'text', age: 'int' },
      order: { id: 'text' },
    });
    addMigration('drop_order', 201, { user: { id: 'text', age: 'int' } });
    write('src/age.spec.ts', "readFileSync('./drizzle/0001_age.sql')");
    commit();
    git('checkout', '-q', 'develop');
    addMigration('phone', 300, {
      user: { id: 'text', phone: 'text' },
      order: { id: 'text' },
    });
    commit();
    git('checkout', '-q', 'feature');

    expect(mergeAndRenumber().status).toBe(0);

    expect(journal().entries).toEqual([
      { idx: 0, when: 100, tag: '0000_init' },
      { idx: 1, when: 300, tag: '0001_phone' },
      { idx: 2, when: 301, tag: '0002_age' },
      { idx: 3, when: 302, tag: '0003_drop_order' },
    ]);
    expect(snapshot(2)).toMatchObject({
      id: 'age',
      prevId: 'phone',
      tables: {
        user: { id: 'text', phone: 'text', age: 'int' },
        order: { id: 'text' },
      },
    });
    expect(snapshot(3)).toMatchObject({ id: 'drop_order', prevId: 'age' });
    expect(snapshot(3).tables).toEqual({
      user: { id: 'text', phone: 'text', age: 'int' },
    });
    expect(read('drizzle/0002_age.sql')).toBe('-- age');
    expect(read('src/age.spec.ts')).toContain('0002_age.sql');
    expect(
      git('diff', '--cached', '--name-status', 'develop', '--', 'drizzle')
        .trim()
        .split('\n'),
    ).toEqual([
      'A\tdrizzle/0002_age.sql',
      'A\tdrizzle/0003_drop_order.sql',
      'A\tdrizzle/meta/0002_snapshot.json',
      'A\tdrizzle/meta/0003_snapshot.json',
      'M\tdrizzle/meta/_journal.json',
    ]);
    expect(git('ls-files', '-u')).toBe('');
  });

  it('兩邊把同一個欄位改成不同的值時停下來，不改任何檔案', () => {
    addMigration('id_uuid', 200, {
      user: { id: 'uuid' },
      order: { id: 'text' },
    });
    commit();
    git('checkout', '-q', 'develop');
    addMigration('id_int', 300, { user: { id: 'int' }, order: { id: 'text' } });
    commit();
    git('checkout', '-q', 'feature');

    const { status, stderr } = mergeAndRenumber();

    expect(status).toBe(1);
    expect(stderr).toContain('tables > user > id');
    expect(existsSync(join(repo, 'drizzle/0001_id_uuid.sql'))).toBe(true);
    expect(git('ls-files', '-u')).not.toBe('');
  });

  it('分支改到 develop 既有的 migration 時拒絕執行', () => {
    write('drizzle/0000_init.sql', '-- changed');
    addMigration('age', 200, { user: { id: 'text', age: 'int' } });
    commit();
    git('checkout', '-q', 'develop');
    write('README.md', 'develop');
    commit();
    git('checkout', '-q', 'feature');

    const { status, stderr } = mergeAndRenumber();

    expect(status).toBe(1);
    expect(stderr).toContain('drizzle/0000_init.sql');
  });

  it('同一份 SQL 已在 develop 時拒絕執行', () => {
    addMigration('age', 200, { user: { id: 'text', age: 'int' } });
    commit();
    git('checkout', '-q', 'develop');
    addMigration('phone', 300, { user: { id: 'text', phone: 'text' } });
    addMigration('age', 301, {
      user: { id: 'text', phone: 'text', age: 'int' },
    });
    commit();
    git('checkout', '-q', 'feature');

    const { status, stderr } = mergeAndRenumber();

    expect(status).toBe(1);
    expect(stderr).toContain('0001_age is already in develop as 0002_age');
  });
});

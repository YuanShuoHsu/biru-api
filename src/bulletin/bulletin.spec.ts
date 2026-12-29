import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { TasksService } from '../tasks/tasks.service.js';

import { AnnouncementsService } from './announcements.service.js';
import { DEFAULT_HANDBOOK_SECTIONS } from './default-handbook.js';
import { HandbookService } from './handbook.service.js';
import { HandoverNotesService } from './handover-notes.service.js';

const day = (offset: number) =>
  platformDateString(new Date(Date.now() + offset * DAY_MS));

const person = (id: string) => ({
  id,
  name: id,
  email: `${id}@example.com`,
});

const notice = {
  title: '牛奶改放位置',
  content: '改放吧台冷藏第二層',
  startsOn: day(0),
  requiresRead: true,
};

const emails = (people: { email: string }[]) =>
  people.map(({ email }) => email.split('@')[0]);

describe('bulletin', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let announcements: AnnouncementsService;
  let handbook: HandbookService;
  let handovers: HandoverNotesService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    announcements = new AnnouncementsService(db);
    handbook = new HandbookService(db);
    handovers = new HandoverNotesService(db);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, "user", announcement, handbook_draft, handbook_version cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, email, role, first_name, last_name) values
        ('platform', 'platform', 'platform@example.com', 'admin', 'x', 'x'),
        ('manager', 'manager', 'manager@example.com', 'user', 'x', 'x'),
        ('both', 'both', 'both@example.com', 'user', 'x', 'x'),
        ('bar', 'bar', 'bar@example.com', 'user', 'x', 'x'),
        ('left', 'left', 'left@example.com', 'user', 'x', 'x'),
        ('other', 'other', 'other@example.com', 'user', 'x', 'x');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('m1', 'biru', 'platform', 'owner', now()),
        ('m2', 'biru', 'manager', 'admin', now()),
        ('m3', 'biru', 'both', 'member', now()),
        ('m4', 'biru', 'bar', 'member', now()),
        ('m5', 'biru', 'left', 'member', now()),
        ('m6', 'cafe', 'both', 'member', now()),
        ('m7', 'cafe', 'other', 'member', now());
      insert into team (id, name, organization_id, created_at) values
        ('bar-team', '吧台', 'biru', now()), ('cafe-team', '吧台', 'cafe', now());
      insert into team_member (id, team_id, user_id) values ('t1', 'bar-team', 'bar'), ('t2', 'cafe-team', 'both');
      insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at) values
        ('e1', 'biru', 'left', now() - interval '1 year', now() - interval '1 day');
    `);
  });

  const mineOf = async (organizationId: string, userId: string) =>
    (await announcements.findMine(organizationId, userId)).map(({ id }) => id);

  describe('公告', () => {
    it('只給本店在職員工看，不含發布者、平台管理員與離職員工', async () => {
      const { id } = await announcements.create(
        'biru',
        notice,
        person('manager'),
      );

      await expect(mineOf('biru', 'both')).resolves.toEqual([id]);
      await expect(mineOf('biru', 'bar')).resolves.toEqual([id]);
      await expect(mineOf('cafe', 'both')).resolves.toEqual([]);
      for (const userId of ['manager', 'platform', 'left', 'other'])
        await expect(mineOf('biru', userId), userId).resolves.toEqual([]);

      const readers = await announcements.findReaders('biru', id);
      expect(emails(readers.unread)).toEqual(['bar', 'both']);
      await expect(announcements.findReaders('cafe', id)).rejects.toMatchObject(
        { response: { code: 'announcementNotFound' } },
      );
    });

    it('指定組別時只給該組看，組別要屬於本店；組別刪除後不會變成全店', async () => {
      const { id } = await announcements.create(
        'biru',
        { ...notice, teamIds: ['bar-team'] },
        person('manager'),
      );
      await expect(mineOf('biru', 'bar')).resolves.toEqual([id]);
      await expect(mineOf('biru', 'both')).resolves.toEqual([]);

      await expect(
        announcements.create(
          'biru',
          { ...notice, teamIds: ['cafe-team'] },
          person('manager'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'announcementTeamNotFound' },
      });

      await client.exec(`delete from team where id = 'bar-team'`);
      await expect(mineOf('biru', 'both')).resolves.toEqual([]);
      await expect(
        announcements.update('biru', id, {
          title: '改標題',
          teamIds: ['bar-team'],
        }),
      ).resolves.toEqual({ id });
    });

    it('只在期間內顯示，列表標出狀態', async () => {
      const create = (title: string, startsOn: string, endsOn: string | null) =>
        announcements.create(
          'biru',
          { ...notice, title, startsOn, endsOn },
          person('manager'),
        );
      await create('還沒開始', day(1), null);
      const today = await create('最後一天', day(-1), day(0));
      await create('結束了', day(-3), day(-1));

      await expect(mineOf('biru', 'bar')).resolves.toEqual([today.id]);
      const { data, total } = await announcements.findAll('biru', {});
      expect(total).toBe(3);
      expect(data.map(({ title, status }) => [title, status])).toEqual([
        ['還沒開始', 'scheduled'],
        ['最後一天', 'active'],
        ['結束了', 'ended'],
      ]);
    });

    it('結束日不能早於開始日，不用按已讀的一定要有結束日', async () => {
      await expect(
        announcements.create(
          'biru',
          { ...notice, endsOn: day(-1) },
          person('manager'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'announcementInvalidPeriod' },
      });
      const { id } = await announcements.create(
        'biru',
        { ...notice, endsOn: day(3) },
        person('manager'),
      );
      await expect(
        announcements.update('biru', id, { requiresRead: false, endsOn: null }),
      ).rejects.toMatchObject({
        response: { code: 'announcementEndRequired' },
      });
      await expect(
        announcements.update('biru', id, { requiresRead: false }),
      ).resolves.toEqual({ id });
    });

    it('重複按已讀只留第一次；改內容後要求重新確認才會變回未讀', async () => {
      const { id } = await announcements.create(
        'biru',
        notice,
        person('manager'),
      );
      await announcements.markRead('biru', id, 1, person('bar'));
      const [{ readAt }] = await announcements.findMine('biru', 'bar');
      await announcements.markRead('biru', id, 1, person('bar'));
      expect(readAt).toBeInstanceOf(Date);
      await expect(
        announcements.findMine('biru', 'bar'),
      ).resolves.toMatchObject([{ readAt }]);
      await expect(announcements.findAll('biru', {})).resolves.toMatchObject({
        data: [{ readCount: 1, audienceCount: 2 }],
      });

      await announcements.update('biru', id, { content: '改放第三層' });
      await expect(
        announcements.findMine('biru', 'bar'),
      ).resolves.toMatchObject([{ content: '改放第三層', readAt }]);

      await announcements.update('biru', id, { requestReread: true });
      await expect(
        announcements.findMine('biru', 'bar'),
      ).resolves.toMatchObject([{ version: 2, readAt: null }]);
      await expect(
        announcements.markRead('biru', id, 1, person('bar')),
      ).rejects.toMatchObject({ response: { code: 'announcementChanged' } });
    });

    it('對象以外的人不能按已讀；離職後保留已讀紀錄、不列入未讀', async () => {
      const { id } = await announcements.create(
        'biru',
        notice,
        person('manager'),
      );
      for (const userId of ['other', 'platform', 'left'])
        await expect(
          announcements.markRead('biru', id, 1, person(userId)),
          userId,
        ).rejects.toMatchObject({ response: { code: 'announcementNotFound' } });

      await announcements.markRead('biru', id, 1, person('bar'));
      await client.exec(`delete from member where user_id = 'bar'`);
      const { read, unread } = await announcements.findReaders('biru', id);
      expect(emails(read)).toEqual(['bar']);
      expect(emails(unread)).toEqual(['both']);
    });

    it('發給所有門市的公告：兩店員工按一次就好，各店只看得到自己的名單，門市不能改', async () => {
      const { id } = await announcements.create(
        null,
        notice,
        person('platform'),
      );
      await announcements.markRead('cafe', id, 1, person('both'));
      await announcements.markRead('cafe', id, 1, person('other'));

      await expect(
        announcements.findMine('biru', 'both'),
      ).resolves.toMatchObject([
        { isBrandWide: true, readAt: expect.any(Date) as Date },
      ]);
      const biru = await announcements.findReaders('biru', id);
      expect(emails(biru.read)).toEqual(['both']);
      expect(emails(biru.unread)).toEqual(['bar', 'manager']);
      const cafe = await announcements.findReaders('cafe', id);
      expect(emails(cafe.read)).toEqual(['both', 'other']);

      for (const attempt of [
        () => announcements.update('biru', id, { title: '改' }),
        () => announcements.remove('biru', id),
      ])
        await expect(attempt()).rejects.toMatchObject({
          response: { code: 'announcementNotFound' },
        });
      await announcements.remove(null, id);
      await expect(mineOf('biru', 'both')).resolves.toEqual([]);
    });
  });

  describe('交接事項', () => {
    const viewer = (userId: string, canDeleteAny = false) => ({
      userId,
      canDeleteAny,
    });

    it('門市分開；先處理的人與時間不會被後來的人蓋掉，也能改回未處理', async () => {
      const { id } = await handovers.create(
        'biru',
        { content: '製冰機有異音' },
        person('bar'),
      );
      await expect(
        handovers.findAll('cafe', {}, viewer('both')),
      ).resolves.toEqual({ data: [], total: 0 });
      await expect(
        handovers.setResolved('cafe', id, true, person('both')),
      ).rejects.toMatchObject({ response: { code: 'handoverNoteNotFound' } });

      await handovers.setResolved('biru', id, true, person('both'));
      await handovers.setResolved('biru', id, true, person('manager'));
      await expect(
        handovers.findAll('biru', { resolved: true }, viewer('bar')),
      ).resolves.toMatchObject({
        data: [{ resolvedByName: 'both', canDelete: true }],
        total: 1,
      });

      await handovers.setResolved('biru', id, false, person('bar'));
      await expect(
        handovers.findAll('biru', { resolved: false }, viewer('both')),
      ).resolves.toMatchObject({
        data: [{ resolvedByName: null, resolvedAt: null, canDelete: false }],
      });
    });

    it('店員只能刪自己寫的，有權限的人能刪別人寫的', async () => {
      const { id } = await handovers.create(
        'biru',
        { content: '少一把刀' },
        person('bar'),
      );
      await expect(
        handovers.remove('biru', id, viewer('both')),
      ).rejects.toMatchObject({ response: { code: 'handoverNoteNotFound' } });
      await expect(
        handovers.remove('cafe', id, viewer('manager', true)),
      ).rejects.toMatchObject({ response: { code: 'handoverNoteNotFound' } });
      await handovers.remove('biru', id, viewer('manager', true));
      await expect(
        handovers.findAll('biru', {}, viewer('bar')),
      ).resolves.toMatchObject({ total: 0 });
    });
  });

  it('處理滿保存期限的交接自動刪除，不留存；還沒處理的一直保留', async () => {
    const [old, recent] = await Promise.all(
      ['舊的', '剛處理的', '沒處理的'].map((content) =>
        handovers.create('biru', { content }, person('bar')),
      ),
    );
    await client.exec(
      `update handover_note set created_at = now() - interval '2 years'`,
    );
    for (const { id } of [old, recent])
      await handovers.setResolved('biru', id, true, person('bar'));
    await client.query(
      `update handover_note set resolved_at = now() - interval '7 months' where id = $1`,
      [old.id],
    );
    await client.exec('delete from deleted_record');
    const tasks = new (
      TasksService as unknown as new (db: DrizzleDB) => TasksService
    )(db);

    await tasks.handleHandoverNoteRetentionCron();

    const { rows } = await client.query(
      'select content from handover_note order by content',
    );
    expect(rows).toEqual([{ content: '剛處理的' }, { content: '沒處理的' }]);
    await expect(
      client.query('select 1 from deleted_record'),
    ).resolves.toMatchObject({ rows: [] });
  });

  describe('員工守則', () => {
    const publish = async (
      requiresRead: boolean,
      edit?: (
        sections: { id?: string; title: string; content: string }[],
      ) => { id?: string; title: string; content: string }[],
    ) => {
      let draft = await handbook.findDraft();
      if (edit)
        draft = await handbook.saveDraft(
          {
            expectedUpdatedAt: draft.updatedAt?.toISOString() ?? null,
            sections: edit(draft.sections),
          },
          person('platform'),
        );

      return handbook.publish(
        {
          expectedUpdatedAt: draft.updatedAt?.toISOString() ?? null,
          requiresRead,
        },
        person('platform'),
      );
    };

    it('發布前員工看不到；第一版用預設守則且一律要確認', async () => {
      await expect(handbook.findCurrent('biru', 'bar')).resolves.toBeNull();
      await expect(handbook.findDraft()).resolves.toMatchObject({
        sections: DEFAULT_HANDBOOK_SECTIONS,
        updatedAt: null,
        publishedVersion: null,
        publishable: true,
      });

      await publish(false);

      await expect(handbook.findCurrent('biru', 'bar')).resolves.toMatchObject({
        version: 1,
        sections: DEFAULT_HANDBOOK_SECTIONS,
        needsRead: true,
        readVersion: null,
        changes: [],
      });
      await expect(
        handbook.findCurrent('biru', 'platform'),
      ).resolves.toMatchObject({ needsRead: false });
      await expect(publish(true)).rejects.toMatchObject({
        response: { code: 'handbookUnchanged' },
      });
    });

    it('小改不用重新確認，重要改版要；差異從自己上次確認的版本算起', async () => {
      await publish(true);
      await handbook.markRead('cafe', 1, person('both'));
      await expect(handbook.findCurrent('biru', 'both')).resolves.toMatchObject(
        { needsRead: false },
      );

      await publish(false, ([first, ...rest]) => [
        { ...first, content: '改過的說明' },
        ...rest,
      ]);
      await expect(handbook.findCurrent('biru', 'both')).resolves.toMatchObject(
        { version: 2, needsRead: false, readVersion: 1 },
      );

      await publish(true, ([first, , ...rest]) => [
        { title: '新段落', content: '內容' },
        first,
        ...rest,
      ]);
      const current = await handbook.findCurrent('biru', 'both');
      expect(current).toMatchObject({ version: 3, needsRead: true });
      expect(current?.changes.map(({ title, type }) => [title, type])).toEqual([
        ['新段落', 'added'],
        [DEFAULT_HANDBOOK_SECTIONS[0].title, 'updated'],
        [DEFAULT_HANDBOOK_SECTIONS[1].title, 'removed'],
      ]);

      await expect(
        handbook.markRead('biru', 2, person('both')),
      ).rejects.toMatchObject({ response: { code: 'handbookChanged' } });
      await handbook.markRead('biru', 3, person('both'));
      const { read, unread } = await handbook.findReaders('biru');
      expect(emails(read)).toEqual(['both']);
      expect(read[0].readAt).toBeInstanceOf(Date);
      expect(emails(unread)).toEqual(['bar', 'manager']);

      const versions = await handbook.findVersions();
      expect(
        versions.map(({ version, changes }) => [version, changes.length]),
      ).toEqual([
        [3, 2],
        [2, 1],
        [1, 0],
      ]);
    });

    it('草稿被別人改過時回 409；段落 id 對不上時拒絕', async () => {
      const sections = [{ title: '上班前', content: '洗手' }];
      const saved = await handbook.saveDraft(
        { expectedUpdatedAt: null, sections },
        person('platform'),
      );
      const conflict = { response: { code: 'handbookDraftModified' } };
      await expect(
        handbook.saveDraft(
          { expectedUpdatedAt: null, sections },
          person('platform'),
        ),
      ).rejects.toMatchObject(conflict);
      await expect(
        handbook.publish(
          { expectedUpdatedAt: null, requiresRead: true },
          person('platform'),
        ),
      ).rejects.toMatchObject(conflict);
      await expect(
        handbook.saveDraft(
          {
            expectedUpdatedAt: saved.updatedAt!.toISOString(),
            sections: [{ ...sections[0], id: 'default-1' }],
          },
          person('platform'),
        ),
      ).rejects.toMatchObject({
        response: { code: 'handbookSectionNotFound' },
      });
    });

    it('只調整順序也能發布', async () => {
      await publish(true);
      const draft = await publish(false, (sections) => sections.toReversed());

      expect(draft).toMatchObject({ publishedVersion: 2, publishable: false });
    });
  });
});

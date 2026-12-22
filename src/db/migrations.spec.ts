import { readdirSync, readFileSync } from 'node:fs';

type Journal = { entries: { idx: number; when: number; tag: string }[] };

const { entries } = JSON.parse(
  readFileSync('./drizzle/meta/_journal.json', 'utf8'),
) as Journal;

describe('drizzle/meta/_journal.json', () => {
  it('編號連續，且每個 migration 檔案都在 journal 中', () => {
    expect(entries.map(({ idx }) => idx)).toEqual(entries.map((_, i) => i));
    expect(entries.map(({ tag }) => Number(tag.slice(0, 4)))).toEqual(
      entries.map(({ idx }) => idx),
    );
    expect(entries.map(({ tag }) => `${tag}.sql`)).toEqual(
      readdirSync('./drizzle').filter((file) => file.endsWith('.sql')),
    );
  });

  it('when 逐一遞增，否則 migrator 會跳過較小的那個而沒有任何訊息', () => {
    // 0035 在有這個檢查之前就已經比 0034 小
    const skippable = entries
      .slice(1)
      .filter(({ when }, i) => when <= entries[i].when)
      .map(({ tag }) => tag);

    expect(skippable).toEqual(['0035_add_sort_order_to_menu_item_add_on']);
  });
});

import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import {
  checklistItemTypeEnum,
  checklistTimingEnum,
} from '../db/schema/checklists.js';
import { languagesEnum } from '../db/schema/enums.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';

import { ChecklistRunCsvService } from './checklist-run-csv.service.js';
import type { ChecklistRunsService } from './checklist-runs.service.js';

const translations = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as { reports: Record<string, Record<string, string>> };

const i18n = {
  t: (
    key: string,
    { args = {}, lang }: { args?: Record<string, unknown>; lang: string },
  ) => {
    const [, , group, name] = key.split('.');

    return translations(lang).reports[group][name].replace(
      /\{(\w+)\}/g,
      (_, arg: string) => String(args[arg]),
    );
  },
} as unknown as I18nService<I18nTranslations>;

const unfilled = {
  id: 'item',
  unit: null,
  minValue: null,
  maxValue: null,
  checked: null,
  value: null,
  outOfRange: false,
  actionNote: null,
  filledByName: null,
  filledByEmail: null,
  filledAt: null,
};
const byAmy = {
  filledByName: 'Amy',
  filledByEmail: 'amy@example.com',
  filledAt: new Date('2026-11-16T01:30:00Z'),
};

describe('ChecklistRunCsvService', () => {
  const runsService = { exportRuns: vi.fn() };
  const service = new ChecklistRunCsvService(
    i18n,
    runsService as unknown as ChecklistRunsService,
  );

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(languagesEnum.enumValues)('每個時機與類型在 %s 都有翻譯', (lang) => {
    const { reports } = translations(lang);

    expect(Object.keys(reports.checklistTimings).sort()).toEqual(
      [...checklistTimingEnum.enumValues].sort(),
    );
    expect(Object.keys(reports.checklistItemTypes).sort()).toEqual(
      [...checklistItemTypeEnum.enumValues].sort(),
    );
  });

  it('一個項目一列，沒填的項目也列出，合格範圍依上下限呈現', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const number = { ...unfilled, type: 'number', unit: '°C' };
    runsService.exportRuns.mockResolvedValue([
      {
        businessDate: '2026-11-16',
        name: '開店',
        timing: 'opening',
        items: [
          {
            ...unfilled,
            ...byAmy,
            label: '開燈',
            type: 'check',
            checked: true,
          },
          {
            ...unfilled,
            ...byAmy,
            label: '開門',
            type: 'check',
            checked: false,
          },
          {
            ...number,
            ...byAmy,
            label: '冷藏庫',
            minValue: 0,
            maxValue: 7,
            value: 9.5,
            outOfRange: true,
            actionNote: '移到備用冰箱,已報修',
          },
          {
            ...number,
            ...byAmy,
            label: '冷凍庫',
            maxValue: -18,
            value: -20,
          },
          { ...number, label: '熱藏櫃', minValue: 60 },
          { ...number, label: '室溫' },
          { ...unfilled, label: '拖地', type: 'check' },
        ],
      },
    ]);
    const query = { from: '2026-11-01', outOfRange: true };

    const csv = await service.runs('biru', query);

    expect(runsService.exportRuns).toHaveBeenCalledWith('biru', query);
    expect(csv.replace('\uFEFF', '').split('\r\n')).toEqual([
      '營業日,檢查表,時機,檢查項目,類型或合格範圍,檢查結果,單位,超出範圍,處置說明,填寫人,電子信箱,填寫時間',
      '2026-11-16,開店,開店,開燈,勾選,已勾選,,,,Amy,amy@example.com,2026-11-16 09:30:00',
      '2026-11-16,開店,開店,開門,勾選,取消勾選,,,,Amy,amy@example.com,2026-11-16 09:30:00',
      '2026-11-16,開店,開店,冷藏庫,合格範圍 0～7,9.5,°C,是,"移到備用冰箱,已報修",Amy,amy@example.com,2026-11-16 09:30:00',
      '2026-11-16,開店,開店,冷凍庫,合格範圍 -18 以下,-20,°C,否,,Amy,amy@example.com,2026-11-16 09:30:00',
      '2026-11-16,開店,開店,熱藏櫃,合格範圍 60 以上,,°C,,,,,',
      '2026-11-16,開店,開店,室溫,數值,,°C,,,,,',
      '2026-11-16,開店,開店,拖地,勾選,,,,,,,',
      '',
    ]);
  });
});

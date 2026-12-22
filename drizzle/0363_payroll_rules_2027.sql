INSERT INTO "payroll_rule_set" ("id","jurisdiction","effective_from","rule_version","rules","origin","sources","rates_carried_from")
SELECT '018f5e27-0000-4000-8000-000000002701', "jurisdiction", '2027-01', 'TW-2027-01', "rules", 'seed', "sources", "effective_from"
FROM "payroll_rule_set"
WHERE "jurisdiction" = 'TW' AND "effective_from" = '2026-01'
ON CONFLICT ("jurisdiction","effective_from") DO NOTHING;--> statement-breakpoint
-- 健保投保金額分級表 116 年版仍在預告，沿用前一期，由每日匯入更新
UPDATE "payroll_rule_set"
SET "rules" = "rules" || jsonb_build_object(
    'withholdingTable', ("rules" -> 'withholdingTable') || '{"year": 2027}'::jsonb
  ) || '{
    "laborPercentBp": 1200,
    "employmentPercentBp": 100,
    "minimumMonthlyWageCents": "3090000",
    "minimumHourlyWageCents": "20500",
    "laborGrades": [30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800],
    "partTimeLaborGrades": [11100, 12540, 13500, 15840, 16500, 17280, 17880, 19047, 20008, 21009, 22000, 23100, 24000, 25250, 26400, 27600, 28590, 29500, 30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800],
    "occupationalGrades": [30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800, 48200, 50600, 53000, 55400, 57800, 60800, 63800, 66800, 69800, 72800],
    "pensionGrades": [1500, 3000, 4500, 6000, 7500, 8700, 9900, 11100, 12540, 13500, 15840, 16500, 17280, 17880, 19047, 20008, 21009, 22000, 23100, 24000, 25250, 26400, 27600, 28590, 29500, 30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800, 48200, 50600, 53000, 55400, 57800, 60800, 63800, 66800, 69800, 72800, 76500, 80200, 83900, 87600, 92100, 96600, 101100, 105600, 110100, 115500, 120900, 126300, 131700, 137100, 142500, 147900, 150000]
  }'::jsonb,
  "unconfirmed" = "unconfirmed" - 'minimumHourlyWageCents',
  "sources" = '[
    {"label": "勞工保險普通事故 12%＋就業保險 1%（116.1.1 起）", "url": "https://www.bli.gov.tw/0110278.html"},
    {"label": "勞工保險投保薪資分級表（116.1.1 起適用）", "url": "https://www.bli.gov.tw/Files/26684"},
    {"label": "勞工職業災害保險投保薪資分級表（116.1.1 起適用）", "url": "https://www.bli.gov.tw/Files/26685"},
    {"label": "勞工退休金月提繳分級表（116.1.1 生效）", "url": "https://www.bli.gov.tw/Files/26719"},
    {"label": "最低工資每月 30,900 元、每小時 205 元（116.1.1 起）", "url": "https://www.mol.gov.tw/1607/1632/1633/99195/"},
    {"label": "116 年度薪資所得扣繳稅額表", "url": "https://www.dot.gov.tw/singlehtml/ch_313?cntId=e0b58bf8365b46069b38672f16e99d41"},
    {"label": "116 年度綜合所得稅免稅額、扣除額及課稅級距不調整", "url": "https://www.mof.gov.tw/singlehtml/384fb3077bb349ea973e7fc6f13b6974?cntId=96d53b8c8d8b4d16954e5d2ffb460107"}
  ]'::jsonb || COALESCE((
    SELECT jsonb_agg("source" ORDER BY "position")
    FROM jsonb_array_elements("sources") WITH ORDINALITY AS "carried" ("source", "position")
    WHERE "source" ->> 'label' NOT LIKE '勞工保險投保薪資分級表（115%'
      AND "source" ->> 'label' NOT LIKE '勞工保險普通事故 11.5%'
      AND "source" ->> 'label' NOT LIKE '115 年度薪資所得扣繳稅額表%'
  ), '[]'::jsonb)
WHERE "jurisdiction" = 'TW' AND "effective_from" = '2027-01';

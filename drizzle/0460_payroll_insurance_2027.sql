-- 116 年就保上限、健保費率與平均眷口數已依正式公告確認；健保分級表的開放資料集還沒有 116 年版，先照健保署公告寫入，已由每日匯入更新的不動
UPDATE "payroll_rule_set"
SET "rules" = "rules" || jsonb_build_object(
    'confirmedYears', COALESCE("rules" -> 'confirmedYears', '{}'::jsonb) || '{"employmentInsuredWageCap": 2027, "healthRates": 2027}'::jsonb
  ) || CASE
    WHEN ("rules" -> 'healthGrades' ->> 0)::integer < 30900 THEN '{
      "healthGrades": [30900, 31800, 33300, 34800, 36300, 38200, 40100, 42000, 43900, 45800, 48200, 50600, 53000, 55400, 57800, 60800, 63800, 66800, 69800, 72800, 76500, 80200, 83900, 87600, 92100, 96600, 101100, 105600, 110100, 115500, 120900, 126300, 131700, 137100, 142500, 147900, 150000, 156400, 162800, 169200, 175600, 182000, 189500, 197000, 204500, 212000, 219500, 228200, 236900, 245600, 254300, 263000, 273000, 283000, 293000, 303000, 313000]
    }'::jsonb
    ELSE '{}'::jsonb
  END,
  "sources" = '[
    {"label": "就業保險投保薪資分級表，上限 50,600 元（116.1.1 施行，勞動部 115.12.30 勞動保 1 字第 1150102990 號令）", "url": "https://www.bli.gov.tw/Files/26857"},
    {"label": "全民健康保險投保金額分級表（116.1.1 生效）", "url": "https://www.nhi.gov.tw/ch/cp-20818-66daa-2569-1.html"},
    {"label": "健保費率 5.17%、平均眷口數 0.56 人（116.1.1 起實施之保險費負擔金額表）", "url": "https://www.nhi.gov.tw/ch/cp-20789-fd959-2576-1.html"}
  ]'::jsonb || COALESCE((
    SELECT jsonb_agg("source" ORDER BY "position")
    FROM jsonb_array_elements("sources") WITH ORDINALITY AS "carried" ("source", "position")
    WHERE "source" ->> 'label' NOT LIKE '就業保險投保薪資分級表草案%'
      AND "source" ->> 'label' NOT LIKE '全民健康保險投保金額分級表（115%'
  ), '[]'::jsonb)
WHERE "jurisdiction" = 'TW' AND "effective_from" >= '2027-01';

-- 就業保險投保薪資分級表仍在預告；正式公告的上限若不同，要另開 migration 更正
UPDATE "payroll_rule_set"
SET "rules" = "rules" || '{"employmentInsuredWageCap": 50600}'::jsonb,
  "sources" = "sources" || '[{"label": "就業保險投保薪資分級表草案，上限 50,600 元（116.1.1 起）", "url": "https://gazette.nat.gov.tw/EG_FileManager/eguploadpub/eg032224/ch08/type3/gov82/num19/Eg.pdf"}]'::jsonb
WHERE "jurisdiction" = 'TW' AND "effective_from" >= '2027-01';

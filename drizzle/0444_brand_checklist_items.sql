-- 只動品牌共用範本；文字被改過的項目維持原樣
UPDATE "checklist_template_item" AS "item" SET "label" = "change"."new_label"
FROM (VALUES
	('開店', '打開「訂單看板」和「廚房出單」，在「廚房出單」按「開始」', '打開「訂單看板」和「廚房出單」，有出現「開始」時要按'),
	('打烊', '確認今天的訂單都處理完，已交給客人的都按「設為已送達」', '確認今天的訂單都處理完，已交給客人的都按「已交給客人」')
) AS "change" ("template_name", "old_label", "new_label"), "checklist_template" AS "template"
WHERE "template"."id" = "item"."template_id" AND "template"."organization_id" IS NULL AND "item"."organization_id" IS NULL
	AND "template"."name" = "change"."template_name" AND "item"."label" = "change"."old_label";--> statement-breakpoint
WITH "anchor" AS (
	SELECT "item"."template_id", "item"."sort_order"
	FROM "checklist_template_item" AS "item"
	JOIN "checklist_template" AS "template" ON "template"."id" = "item"."template_id"
	WHERE "template"."organization_id" IS NULL AND "item"."organization_id" IS NULL
		AND "template"."name" = '開店' AND "item"."label" = '看每張桌子的 QR code 桌卡有沒有不見或褪色'
), "shifted" AS (
	UPDATE "checklist_template_item" AS "item" SET "sort_order" = "item"."sort_order" + 2
	FROM "anchor"
	WHERE "item"."template_id" = "anchor"."template_id" AND "item"."organization_id" IS NULL AND "item"."sort_order" > "anchor"."sort_order"
)
INSERT INTO "checklist_template_item" ("id", "template_id", "label", "type", "sort_order")
SELECT gen_random_uuid()::text, "anchor"."template_id", "added"."label", 'check', "anchor"."sort_order" + "added"."offset"
FROM "anchor", (VALUES
	('確認緊急出口、樓梯和滅火器前面沒有放東西', 1),
	('看「公告與交接」，接手待處理的交接', 2)
) AS "added" ("label", "offset");--> statement-breakpoint
UPDATE "checklist_template" SET "sort_order" = "sort_order" + 1 WHERE "organization_id" IS NULL AND "timing" = 'closing';--> statement-breakpoint
WITH "created" AS (
	INSERT INTO "checklist_template" ("id", "name", "timing", "sort_order")
	SELECT gen_random_uuid()::text, '營業中', 'anytime', 1
	WHERE NOT EXISTS (SELECT 1 FROM "checklist_template" WHERE "organization_id" IS NULL AND "name" = '營業中')
	RETURNING "id"
)
INSERT INTO "checklist_template_item" ("id", "template_id", "label", "type", "unit", "min_value", "max_value", "sort_order")
SELECT gen_random_uuid()::text, "created"."id", "item"."label", "item"."type"::"public"."checklist_item_type", "item"."unit", "item"."min_value"::numeric, "item"."max_value"::numeric, "item"."sort_order"
FROM "created", (VALUES
	('吧台冷藏溫度', 'number', '°C', 0, 7, 0),
	('吧台冷凍溫度', 'number', '°C', NULL, -18, 1),
	('廚房冷藏溫度', 'number', '°C', 0, 7, 2),
	('廚房冷凍溫度', 'number', '°C', NULL, -18, 3),
	('丟掉放在室溫超過 2 小時的熟食和奶類', 'check', NULL, NULL, NULL, 4),
	('換掉用過的抹布，把刀和砧板洗乾淨、消毒', 'check', NULL, NULL, NULL, 5),
	('補洗手台的洗手乳和擦手紙', 'check', NULL, NULL, NULL, 6),
	('清洗手間、座位區和回收檯', 'check', NULL, NULL, NULL, 7),
	('倒掉快滿的垃圾桶', 'check', NULL, NULL, NULL, 8)
) AS "item" ("label", "type", "unit", "min_value", "max_value", "sort_order");--> statement-breakpoint
UPDATE "checklist_template" SET "updated_at" = now() WHERE "organization_id" IS NULL AND "name" IN ('開店', '打烊');

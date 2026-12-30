CREATE TABLE "checklist_store_setting" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"template_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"excluded_item_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checklist_store_setting" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "checklist_template" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "checklist_template_item" ADD COLUMN "organization_id" text;--> statement-breakpoint
ALTER TABLE "checklist_store_setting" ADD CONSTRAINT "checklist_store_setting_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checklist_store_setting" ADD CONSTRAINT "checklist_store_setting_template_id_checklist_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."checklist_template"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checklist_store_setting_organization_template_uidx" ON "checklist_store_setting" USING btree ("organization_id","template_id");--> statement-breakpoint
CREATE INDEX "checklist_store_setting_template_idx" ON "checklist_store_setting" USING btree ("template_id");--> statement-breakpoint
ALTER TABLE "checklist_template_item" ADD CONSTRAINT "checklist_template_item_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checklist_template_item_organization_idx" ON "checklist_template_item" USING btree ("organization_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."checklist_store_setting" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();--> statement-breakpoint
INSERT INTO "checklist_template" ("id", "name", "timing", "sort_order") VALUES
	(gen_random_uuid()::text, '開店', 'opening', 0),
	(gen_random_uuid()::text, '打烊', 'closing', 1);--> statement-breakpoint
INSERT INTO "checklist_template_item" ("id", "template_id", "label", "type", "unit", "min_value", "max_value", "sort_order")
SELECT gen_random_uuid()::text, "template"."id", "item"."label", "item"."type"::"public"."checklist_item_type", "item"."unit", "item"."min_value"::numeric, "item"."max_value"::numeric, "item"."sort_order"
FROM (VALUES
	('開店', '開照明、空調和排油煙機', 'check', NULL, NULL, NULL, 0),
	('開店', '吧台冷藏溫度', 'number', '°C', 0, 7, 1),
	('開店', '吧台冷凍溫度', 'number', '°C', NULL, -18, 2),
	('開店', '廚房冷藏溫度', 'number', '°C', 0, 7, 3),
	('開店', '廚房冷凍溫度', 'number', '°C', NULL, -18, 4),
	('開店', '開咖啡機和磨豆機，預熱完再試做一杯', 'check', NULL, NULL, NULL, 5),
	('開店', '確認製冰機有冰，出冰口乾淨', 'check', NULL, NULL, NULL, 6),
	('開店', '檢查牛奶、食材和備料的日期，過期的丟掉；系統沒有自動報廢的才登記', 'check', NULL, NULL, NULL, 7),
	('開店', '確認洗手台有水、洗手乳和擦手紙', 'check', NULL, NULL, NULL, 8),
	('開店', '看炸油的顏色、氣味和油量，要換就整鍋換', 'check', NULL, NULL, NULL, 9),
	('開店', '擦吧台、桌面和座位區，確認回收檯是空的', 'check', NULL, NULL, NULL, 10),
	('開店', '看每張桌子的 QR code 桌卡有沒有不見或褪色', 'check', NULL, NULL, NULL, 11),
	('開店', '打開「訂單看板」和「廚房出單」，在「廚房出單」按「開始」', 'check', NULL, NULL, NULL, 12),
	('開店', '確認取餐看板有畫面，發票機有電、有紙', 'check', NULL, NULL, NULL, 13),
	('開店', '把賣完的品項改成「售完」，補到貨的改回「供應中」', 'check', NULL, NULL, NULL, 14),
	('開店', '點錢櫃現金', 'number', '元', 0, NULL, 15),
	('打烊', '確認今天的訂單都處理完，已交給客人的都按「設為已送達」', 'check', NULL, NULL, NULL, 0),
	('打烊', '確認座位區和洗手間沒有客人', 'check', NULL, NULL, NULL, 1),
	('打烊', '收回收檯的餐具，全部洗淨、消毒、晾乾後收好', 'check', NULL, NULL, NULL, 2),
	('打烊', '清洗咖啡機的沖煮頭和蒸氣管', 'check', NULL, NULL, NULL, 3),
	('打烊', '清洗磨豆機的豆槽，擦乾', 'check', NULL, NULL, NULL, 4),
	('打烊', '清洗果汁機、慢磨機、均質機和刷茶器', 'check', NULL, NULL, NULL, 5),
	('打烊', '照說明書清洗、消毒製冰機的外蓋、出冰口和滴水盤', 'check', NULL, NULL, NULL, 6),
	('打烊', '撈掉炸油裡的油渣，趁油還在油炸溫度時測總極性化合物', 'number', '%', 0, 24.9, 7),
	('打烊', '等炸油冷卻到說明書寫的安全溫度，濾油，再洗炸籃和機器外面', 'check', NULL, NULL, NULL, 8),
	('打烊', '丟掉只能放當天的茶湯和備料並登記報廢，其他寫上日期、蓋好放回冰箱', 'check', NULL, NULL, NULL, 9),
	('打烊', '擦乾淨爐台、烤箱和微波爐裡面', 'check', NULL, NULL, NULL, 10),
	('打烊', '洗水槽，清掉排水口的殘渣', 'check', NULL, NULL, NULL, 11),
	('打烊', '掃拖座位區、吧台和廚房的地板', 'check', NULL, NULL, NULL, 12),
	('打烊', '倒垃圾、廚餘和回收，洗乾淨垃圾桶並蓋好', 'check', NULL, NULL, NULL, 13),
	('打烊', '再看一次冰箱，門有關好、溫度正常', 'check', NULL, NULL, NULL, 14),
	('打烊', '點錢櫃現金，點完留下固定的零錢，其餘上鎖收好', 'number', '元', 0, NULL, 15),
	('打烊', '關掉爐台、油炸機、烤箱、排油煙機、照明和空調，冰箱、製冰機和網路設備不關', 'check', NULL, NULL, NULL, 16),
	('打烊', '門窗上鎖', 'check', NULL, NULL, NULL, 17)
) AS "item" ("template_name", "label", "type", "unit", "min_value", "max_value", "sort_order")
JOIN "checklist_template" "template" ON "template"."organization_id" IS NULL AND "template"."name" = "item"."template_name";--> statement-breakpoint
-- 內容和品牌共用範本完全相同的門市範本改用品牌的
CREATE TEMP TABLE "checklist_brand_match" AS
WITH "content" AS (
	SELECT "template"."id", "template"."organization_id", "template"."name", "template"."timing", "template"."enabled",
		jsonb_agg(jsonb_build_array("item"."label", "item"."type", "item"."unit", "item"."min_value", "item"."max_value") ORDER BY "item"."sort_order") AS "items"
	FROM "checklist_template" "template"
	JOIN "checklist_template_item" "item" ON "item"."template_id" = "template"."id"
	GROUP BY "template"."id"
)
SELECT DISTINCT ON ("store"."organization_id", "brand"."id")
	"store"."id" AS "store_template_id", "store"."organization_id", "store"."enabled", "brand"."id" AS "brand_template_id"
FROM "content" "store"
JOIN "content" "brand" ON "brand"."organization_id" IS NULL AND "brand"."name" = "store"."name" AND "brand"."timing" = "store"."timing" AND "brand"."items" = "store"."items"
WHERE "store"."organization_id" IS NOT NULL
ORDER BY "store"."organization_id", "brand"."id", "store"."enabled" DESC, "store"."id";--> statement-breakpoint
-- 改過、停用或刪掉預設範本的門市維持原樣，不自動多出品牌共用範本
INSERT INTO "checklist_store_setting" ("id", "organization_id", "template_id", "enabled")
SELECT gen_random_uuid()::text, "organization"."id", "brand"."id", false
FROM "organization"
JOIN "checklist_template" "brand" ON "brand"."organization_id" IS NULL
WHERE (
	EXISTS (SELECT 1 FROM "checklist_setting" WHERE "checklist_setting"."organization_id" = "organization"."id" AND "checklist_setting"."default_templates_created_at" IS NOT NULL)
	OR EXISTS (SELECT 1 FROM "checklist_template" WHERE "checklist_template"."organization_id" = "organization"."id")
)
AND NOT EXISTS (
	SELECT 1 FROM "checklist_brand_match" "match"
	WHERE "match"."organization_id" = "organization"."id" AND "match"."brand_template_id" = "brand"."id" AND "match"."enabled"
);--> statement-breakpoint
UPDATE "checklist_run" SET "template_id" = "match"."brand_template_id" FROM "checklist_brand_match" "match" WHERE "checklist_run"."template_id" = "match"."store_template_id";--> statement-breakpoint
DELETE FROM "checklist_template" USING "checklist_brand_match" "match" WHERE "checklist_template"."id" = "match"."store_template_id";--> statement-breakpoint
DROP TABLE "checklist_brand_match";--> statement-breakpoint
DROP TABLE "checklist_setting" CASCADE;

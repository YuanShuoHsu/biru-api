ALTER TABLE "banner" ADD COLUMN "media_type" "catalog_media_type" DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE "banner" ADD COLUMN "media_url" text;--> statement-breakpoint
ALTER TABLE "store_photo" ADD COLUMN "media_type" "catalog_media_type" DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE "store_photo" ADD COLUMN "media_url" text;--> statement-breakpoint
ALTER TABLE "banner" ADD CONSTRAINT "banner_media_url" CHECK (("banner"."media_type" = 'image') = ("banner"."media_url" IS NULL));--> statement-breakpoint
ALTER TABLE "store_photo" ADD CONSTRAINT "storePhoto_media_url" CHECK (("store_photo"."media_type" = 'image') = ("store_photo"."media_url" IS NULL));
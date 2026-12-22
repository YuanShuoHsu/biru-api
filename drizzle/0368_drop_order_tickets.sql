DROP TABLE "order_ticket_job" CASCADE;--> statement-breakpoint
DROP TYPE "public"."order_ticket_kind";--> statement-breakpoint
DELETE FROM "printer" WHERE "purpose" = 'orderTicket';--> statement-breakpoint
ALTER TABLE "printer" DROP CONSTRAINT "printer_isDefault_check";--> statement-breakpoint
ALTER TABLE "printer" DROP CONSTRAINT "printer_kitchenStationId_check";--> statement-breakpoint
ALTER TABLE "menu_item" DROP CONSTRAINT "menu_item_order_ticket_printer_id_printer_id_fk";--> statement-breakpoint
ALTER TABLE "menu_section" DROP CONSTRAINT "menu_section_order_ticket_printer_id_printer_id_fk";--> statement-breakpoint
DROP INDEX "menuItem_orderTicketPrinterId_idx";--> statement-breakpoint
DROP INDEX "menuSection_orderTicketPrinterId_idx";--> statement-breakpoint
DROP INDEX "printer_organizationId_orderTicket_name_idx";--> statement-breakpoint
ALTER TABLE "kitchen_station" DROP COLUMN "is_expediter";--> statement-breakpoint
ALTER TABLE "menu_item" DROP COLUMN "order_ticket_printer_id";--> statement-breakpoint
ALTER TABLE "menu_section" DROP COLUMN "order_ticket_printer_id";--> statement-breakpoint
DROP INDEX "printer_organizationId_invoice_idx";--> statement-breakpoint
ALTER TABLE "printer" ALTER COLUMN "purpose" SET DATA TYPE text;--> statement-breakpoint
DROP TYPE "public"."printer_purpose";--> statement-breakpoint
CREATE TYPE "public"."printer_purpose" AS ENUM('invoice');--> statement-breakpoint
ALTER TABLE "printer" ALTER COLUMN "purpose" SET DATA TYPE "public"."printer_purpose" USING "purpose"::"public"."printer_purpose";--> statement-breakpoint
CREATE UNIQUE INDEX "printer_organizationId_invoice_idx" ON "printer" USING btree ("organization_id") WHERE "printer"."purpose" = 'invoice';

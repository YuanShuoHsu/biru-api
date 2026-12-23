CREATE TYPE "public"."staff_benefit" AS ENUM('meal', 'drink');--> statement-breakpoint
ALTER TABLE "catalog_section" ADD COLUMN "staff_benefit" "staff_benefit";
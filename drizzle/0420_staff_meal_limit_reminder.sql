CREATE TABLE "staff_meal_limit_reminder" (
	"id" text PRIMARY KEY NOT NULL,
	"employee_id" text NOT NULL,
	"user_id" text NOT NULL,
	"month" text NOT NULL,
	"sent_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_meal_limit_reminder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "staff_meal_limit_reminder" ADD CONSTRAINT "staff_meal_limit_reminder_employee_id_attendance_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."attendance_employee"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_meal_limit_reminder" ADD CONSTRAINT "staff_meal_limit_reminder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staffMealLimitReminder_recipient_uidx" ON "staff_meal_limit_reminder" USING btree ("employee_id","month","user_id");--> statement-breakpoint
CREATE INDEX "staffMealLimitReminder_userId_idx" ON "staff_meal_limit_reminder" USING btree ("user_id");--> statement-breakpoint
CREATE TRIGGER "record_deleted_row" BEFORE DELETE ON "public"."staff_meal_limit_reminder" FOR EACH ROW EXECUTE FUNCTION "public"."record_deleted_row"();

ALTER TABLE "items" ADD COLUMN "overdue_days" integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_overdue_days_check" CHECK ("items"."overdue_days" >= 1);
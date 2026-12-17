CREATE TYPE "public"."attendance_status" AS ENUM('open', 'closed', 'missed');--> statement-breakpoint
CREATE TABLE "attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"clock_in" timestamp with time zone NOT NULL,
	"clock_out" timestamp with time zone,
	"status" "attendance_status" DEFAULT 'open' NOT NULL,
	"note_in" varchar(500) DEFAULT '' NOT NULL,
	"note_out" varchar(500) DEFAULT '' NOT NULL,
	"source" varchar(10) DEFAULT 'self' NOT NULL,
	"edited_by" uuid,
	"edit_reason" varchar(500) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_out_after_in" CHECK ("attendance"."clock_out" is null or "attendance"."clock_out" > "attendance"."clock_in")
);
--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_edited_by_users_id_fk" FOREIGN KEY ("edited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_one_open_uq" ON "attendance" USING btree ("user_id") WHERE "attendance"."status" = 'open';--> statement-breakpoint
CREATE INDEX "attendance_user_in_idx" ON "attendance" USING btree ("user_id","clock_in");--> statement-breakpoint
CREATE INDEX "attendance_in_idx" ON "attendance" USING btree ("clock_in");
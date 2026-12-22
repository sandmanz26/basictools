CREATE TABLE "job_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(200) NOT NULL,
	"department" varchar(120) DEFAULT '' NOT NULL,
	"level" varchar(60) DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by" varchar(200) DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "job_roles_title_uq" ON "job_roles" USING btree (lower("title"));--> statement-breakpoint
-- Seed the catalog from the position titles that already exist (one row per title, case-insensitive).
INSERT INTO "job_roles" ("title", "department", "level")
SELECT DISTINCT ON (lower(regexp_replace(trim("title"), '\s+', ' ', 'g'))) regexp_replace(trim("title"), '\s+', ' ', 'g'), "department", "level"
FROM "positions"
WHERE trim("title") <> '' AND lower(trim("title")) <> 'new position'
ORDER BY lower(regexp_replace(trim("title"), '\s+', ' ', 'g')), "created_at"
ON CONFLICT DO NOTHING;

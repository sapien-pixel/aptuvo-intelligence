CREATE TABLE "funnels" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"steps" jsonb NOT NULL,
	"window_kind" text DEFAULT 'session' NOT NULL,
	"window_days" integer DEFAULT 7 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "funnels_window_kind_check" CHECK ("funnels"."window_kind" in ('session','user')),
	CONSTRAINT "funnels_window_days_check" CHECK ("funnels"."window_days" between 1 and 30)
);
--> statement-breakpoint
ALTER TABLE "funnels" ADD CONSTRAINT "funnels_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "funnels_project_id_idx" ON "funnels" USING btree ("project_id");
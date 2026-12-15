CREATE TABLE "wa_contacts" (
	"wa_id" text PRIMARY KEY NOT NULL,
	"name" text,
	"order_id" uuid,
	"last_message_at" timestamp with time zone,
	"last_inbound_at" timestamp with time zone,
	"last_direction" text,
	"last_preview" text,
	"unread" integer DEFAULT 0 NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wa_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"wa_id" text NOT NULL,
	"direction" text NOT NULL,
	"type" text NOT NULL,
	"body" text,
	"media_id" text,
	"media_mime" text,
	"filename" text,
	"storage_key" text,
	"status" text NOT NULL,
	"error" text,
	"sent_by" text,
	"reply_to" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wa_contacts" ADD CONSTRAINT "wa_contacts_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_wa_id_wa_contacts_wa_id_fk" FOREIGN KEY ("wa_id") REFERENCES "public"."wa_contacts"("wa_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wa_contacts_last_idx" ON "wa_contacts" USING btree ("last_message_at");--> statement-breakpoint
CREATE INDEX "wa_messages_contact_idx" ON "wa_messages" USING btree ("wa_id","created_at");
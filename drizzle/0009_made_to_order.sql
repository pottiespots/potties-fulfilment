ALTER TABLE "products" ADD COLUMN "made_to_order" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "products" SET "made_to_order" = true WHERE "category" = 'pot' AND "for_sale" = true;

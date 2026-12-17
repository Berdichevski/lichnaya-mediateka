CREATE TABLE `media_variants` (
	`id` text PRIMARY KEY NOT NULL,
	`media_id` text NOT NULL,
	`height` integer NOT NULL,
	`width` integer NOT NULL,
	`duration_seconds` real NOT NULL,
	`file_key` text NOT NULL,
	`file_name` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_media_variants_media_height` ON `media_variants` (`media_id`,`height`);--> statement-breakpoint
ALTER TABLE `titles` ADD `owner_id` text;--> statement-breakpoint
-- Legacy ownership is recoverable only from the actual uploader of published media.
UPDATE titles SET owner_id = (
  SELECT MIN(u.user_id) FROM uploads u JOIN media m ON m.id = u.id
  WHERE m.title_id = titles.id AND u.state = 'used'
  HAVING COUNT(DISTINCT u.user_id) = 1 AND COUNT(*) = (SELECT COUNT(*) FROM media WHERE title_id = titles.id)
) WHERE owner_id IS NULL AND EXISTS (
  SELECT 1 FROM uploads u JOIN media m ON m.id = u.id
  WHERE m.title_id = titles.id AND u.state = 'used'
);

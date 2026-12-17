CREATE TABLE `uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`file_key` text NOT NULL,
	`file_name` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`multipart_id` text NOT NULL,
	`parts_json` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'uploading' NOT NULL,
	`release_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_uploads_user_updated` ON `uploads` (`user_id`,`updated_at`);
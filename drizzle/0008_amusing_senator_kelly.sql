CREATE TABLE `processing_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`title_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`run_id` text NOT NULL,
	`files_json` text NOT NULL,
	`subtitles_json` text DEFAULT '[]' NOT NULL,
	`upload_ids_json` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`percent` integer,
	`file_index` integer DEFAULT 0 NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_processing_jobs_user_updated` ON `processing_jobs` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_processing_jobs_title` ON `processing_jobs` (`title_id`);
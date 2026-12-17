CREATE INDEX `idx_media_title_id` ON `media` (`title_id`);--> statement-breakpoint
CREATE INDEX `idx_subtitles_media_id` ON `subtitles` (`media_id`);--> statement-breakpoint
CREATE INDEX `idx_titles_created_at` ON `titles` (`created_at`);
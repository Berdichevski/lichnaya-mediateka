CREATE TABLE `activity_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`title_id` text,
	`title_name` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_activity_events_created` ON `activity_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_activity_events_user_created` ON `activity_events` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `daily_activity` (
	`day` text NOT NULL,
	`user_id` text NOT NULL,
	PRIMARY KEY(`day`, `user_id`)
);
--> statement-breakpoint
CREATE TABLE `user_activity` (
	`user_id` text PRIMARY KEY NOT NULL,
	`last_seen_at` integer NOT NULL,
	`surface` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_user_activity_seen` ON `user_activity` (`last_seen_at`);
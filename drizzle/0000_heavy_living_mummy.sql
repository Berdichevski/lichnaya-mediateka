CREATE TABLE `media` (
	`id` text PRIMARY KEY NOT NULL,
	`title_id` text NOT NULL,
	`season_number` integer,
	`episode_number` integer,
	`episode_title` text,
	`file_key` text NOT NULL,
	`file_name` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `progress` (
	`user_id` text NOT NULL,
	`media_id` text NOT NULL,
	`position_seconds` integer DEFAULT 0 NOT NULL,
	`duration_seconds` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `media_id`)
);
--> statement-breakpoint
CREATE TABLE `subtitles` (
	`id` text PRIMARY KEY NOT NULL,
	`media_id` text NOT NULL,
	`label` text NOT NULL,
	`language` text NOT NULL,
	`file_key` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `titles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`description` text,
	`year` integer,
	`genre` text,
	`poster_key` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);

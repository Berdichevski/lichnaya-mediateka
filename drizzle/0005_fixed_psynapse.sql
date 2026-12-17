CREATE TABLE `registration_attempts` (
	`bucket_key` text PRIMARY KEY NOT NULL,
	`attempts` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_registration_attempts_expires` ON `registration_attempts` (`expires_at`);
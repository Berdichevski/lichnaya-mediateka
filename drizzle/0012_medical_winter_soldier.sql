ALTER TABLE `media` ADD `stream_manifest` text;--> statement-breakpoint
ALTER TABLE `processing_jobs` ADD `stream_manifests_json` text DEFAULT '[]' NOT NULL;
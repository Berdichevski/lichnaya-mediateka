import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const titles = sqliteTable('titles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  description: text('description'),
  year: integer('year'),
  genre: text('genre'),
  rating: real('rating'),
  source_url: text('source_url'),
  poster_key: text('poster_key'),
  owner_id: text('owner_id'),
  deleting_at: integer('deleting_at'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => [index('idx_titles_created_at').on(table.created_at)]);

export const media = sqliteTable('media', {
  id: text('id').primaryKey(),
  title_id: text('title_id').notNull(),
  season_number: integer('season_number'),
  episode_number: integer('episode_number'),
  episode_title: text('episode_title'),
  file_key: text('file_key').notNull(),
  external_url: text('external_url'),
  stream_manifest: text('stream_manifest'),
  source_width: integer('source_width'),
  source_height: integer('source_height'),
  file_name: text('file_name').notNull(),
  content_type: text('content_type').notNull(),
  size_bytes: integer('size_bytes').notNull(),
  created_at: integer('created_at').notNull(),
}, (table) => [index('idx_media_title_id').on(table.title_id)]);

export const subtitles = sqliteTable('subtitles', {
  id: text('id').primaryKey(),
  media_id: text('media_id').notNull(),
  label: text('label').notNull(),
  language: text('language').notNull(),
  file_key: text('file_key').notNull(),
  created_at: integer('created_at').notNull(),
}, (table) => [index('idx_subtitles_media_id').on(table.media_id)]);

export const mediaVariants = sqliteTable('media_variants', {
  id: text('id').primaryKey(),
  media_id: text('media_id').notNull(),
  height: integer('height').notNull(),
  width: integer('width').notNull(),
  duration_seconds: real('duration_seconds').notNull(),
  file_key: text('file_key').notNull(),
  file_name: text('file_name').notNull(),
  content_type: text('content_type').notNull(),
  stream_manifest: text('stream_manifest'),
  size_bytes: integer('size_bytes').notNull(),
  created_at: integer('created_at').notNull(),
}, (table) => [uniqueIndex('idx_media_variants_media_height').on(table.media_id, table.height)]);

export const progress = sqliteTable('progress', {
  user_id: text('user_id').notNull(),
  media_id: text('media_id').notNull(),
  position_seconds: integer('position_seconds').notNull().default(0),
  duration_seconds: integer('duration_seconds').notNull().default(0),
  updated_at: integer('updated_at').notNull(),
}, (table) => [primaryKey({ columns: [table.user_id, table.media_id] })]);

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  display_name: text('display_name').notNull(),
  password_hash: text('password_hash').notNull(),
  created_at: integer('created_at').notNull(),
}, (table) => [index('idx_users_email').on(table.email)]);

export const sessions = sqliteTable('sessions', {
  token_hash: text('token_hash').primaryKey(),
  user_id: text('user_id').notNull(),
  expires_at: integer('expires_at').notNull(),
  created_at: integer('created_at').notNull(),
}, (table) => [index('idx_sessions_user_id').on(table.user_id)]);

export const userActivity = sqliteTable('user_activity', {
  user_id: text('user_id').primaryKey(),
  last_seen_at: integer('last_seen_at').notNull(),
  surface: text('surface').notNull(),
}, (table) => [index('idx_user_activity_seen').on(table.last_seen_at)]);

export const dailyActivity = sqliteTable('daily_activity', {
  day: text('day').notNull(),
  user_id: text('user_id').notNull(),
}, (table) => [primaryKey({ columns: [table.day, table.user_id] })]);

export const activityEvents = sqliteTable('activity_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  user_id: text('user_id').notNull(),
  kind: text('kind').notNull(),
  title_id: text('title_id'),
  title_name: text('title_name'),
  created_at: integer('created_at').notNull(),
}, (table) => [index('idx_activity_events_created').on(table.created_at), index('idx_activity_events_user_created').on(table.user_id, table.created_at)]);

export const uploads = sqliteTable('uploads', {
  id: text('id').primaryKey(),
  user_id: text('user_id').notNull(),
  file_key: text('file_key').notNull(),
  file_name: text('file_name').notNull(),
  content_type: text('content_type').notNull(),
  size_bytes: integer('size_bytes').notNull(),
  multipart_id: text('multipart_id').notNull(),
  parts_json: text('parts_json').notNull().default('[]'),
  state: text('state').notNull().default('uploading'),
  release_id: text('release_id'),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => [index('idx_uploads_user_updated').on(table.user_id, table.updated_at)]);

export const registrationAttempts = sqliteTable('registration_attempts', {
  bucket_key: text('bucket_key').primaryKey(),
  attempts: integer('attempts').notNull(),
  expires_at: integer('expires_at').notNull(),
}, (table) => [index('idx_registration_attempts_expires').on(table.expires_at)]);

export const processingJobs = sqliteTable('processing_jobs', {
  id: text('id').primaryKey(),
  title_id: text('title_id').notNull(),
  user_id: text('user_id').notNull(),
  kind: text('kind').notNull(),
  run_id: text('run_id').notNull(),
  files_json: text('files_json').notNull(),
  subtitles_json: text('subtitles_json').notNull().default('[]'),
  upload_ids_json: text('upload_ids_json').notNull(),
  stream_manifests_json: text('stream_manifests_json').notNull().default('[]'),
  state: text('state').notNull().default('queued'),
  percent: integer('percent'),
  file_index: integer('file_index').notNull().default(0),
  detail: text('detail').notNull().default(''),
  created_at: integer('created_at').notNull(),
  updated_at: integer('updated_at').notNull(),
}, (table) => [index('idx_processing_jobs_user_updated').on(table.user_id, table.updated_at), index('idx_processing_jobs_title').on(table.title_id)]);

export const schemaSql = {
  userActivity: `CREATE TABLE IF NOT EXISTS user_activity (user_id TEXT PRIMARY KEY, last_seen_at INTEGER NOT NULL, surface TEXT NOT NULL)`,
  dailyActivity: `CREATE TABLE IF NOT EXISTS daily_activity (day TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (day, user_id))`,
  activityEvents: `CREATE TABLE IF NOT EXISTS activity_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL, title_id TEXT, title_name TEXT, created_at INTEGER NOT NULL)`,
  processingJobs: `CREATE TABLE IF NOT EXISTS processing_jobs (
    id TEXT PRIMARY KEY, title_id TEXT NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL,
    run_id TEXT NOT NULL, files_json TEXT NOT NULL, subtitles_json TEXT NOT NULL DEFAULT '[]',
    upload_ids_json TEXT NOT NULL, stream_manifests_json TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'queued', percent INTEGER,
    file_index INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`,
  mediaVariants: `CREATE TABLE IF NOT EXISTS media_variants (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL,
    height INTEGER NOT NULL,
    width INTEGER NOT NULL,
    duration_seconds REAL NOT NULL,
    file_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  requestLimits: `CREATE TABLE IF NOT EXISTS request_limits (
    bucket_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  registrationAttempts: `CREATE TABLE IF NOT EXISTS registration_attempts (
    bucket_key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  uploads: `CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    file_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    multipart_id TEXT NOT NULL,
    parts_json TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'uploading',
    release_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  titles: `CREATE TABLE IF NOT EXISTS titles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('film', 'series')),
    description TEXT,
    year INTEGER,
    genre TEXT,
    rating REAL,
    source_url TEXT,
    poster_key TEXT,
    owner_id TEXT,
    deleting_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  media: `CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY,
    title_id TEXT NOT NULL,
    season_number INTEGER,
    episode_number INTEGER,
    episode_title TEXT,
    file_key TEXT NOT NULL,
    external_url TEXT,
    stream_manifest TEXT,
    source_width INTEGER,
    source_height INTEGER,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  subtitles: `CREATE TABLE IF NOT EXISTS subtitles (
    id TEXT PRIMARY KEY,
    media_id TEXT NOT NULL,
    label TEXT NOT NULL,
    language TEXT NOT NULL,
    file_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  progress: `CREATE TABLE IF NOT EXISTS progress (
    user_id TEXT NOT NULL,
    media_id TEXT NOT NULL,
    position_seconds INTEGER NOT NULL DEFAULT 0,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, media_id)
  )`,
  users: `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  sessions: `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
};

export const requestLimits = sqliteTable('request_limits', {
  bucket_key: text('bucket_key').primaryKey(),
  attempts: integer('attempts').notNull(),
  expires_at: integer('expires_at').notNull(),
}, (table) => [index('idx_request_limits_expires').on(table.expires_at)]);

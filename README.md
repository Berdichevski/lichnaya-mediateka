# RenFlix

RenFlix is a full-stack media library for a small, invite-only audience. Members upload their own films and series, watch them across devices, and resume playback from their individual viewing history.

## What it does

- **Library and studio:** browse titles, search the catalog, and manage films, seasons, episodes, artwork, and subtitles. Batch uploads can recognize episode numbers from filenames such as `S02E03`.
- **Upload pipeline:** browser-based FFmpeg processing, progress tracking, and multipart uploads. Finished episodes can appear in the catalog while the rest of the batch is still processing.
- **Playback:** MP4 with HTTP range requests, HLS where available, alternate audio and subtitles, and per-account progress. The player can switch quality when multiple renditions exist.
- **Access and operations:** invite-only registration, uploader permissions, and a separately configured administrator for catalog maintenance and activity summaries.

## Architecture

| Layer | Implementation |
| --- | --- |
| Interface | React, TypeScript, and the Next.js App Router API via Vinext |
| Runtime | Cloudflare Workers, with Vite for development and builds |
| Application data | Cloudflare D1 and Drizzle schema/migrations |
| Media storage | Cloudflare R2 for video, artwork, and subtitle assets |
| Media processing | FFmpeg compiled to WebAssembly, running in a browser worker |
| Playback | Native media APIs and hls.js |

Encoding on the uploader’s device keeps long CPU-bound jobs out of the server request path. It also makes conversion speed and memory use device-dependent. Keep the upload tab open during conversion, and use short, rights-cleared clips to try the workflow locally.

## Run locally

Use Node.js 22.13+ and pnpm.

```sh
pnpm install --frozen-lockfile
pnpm dev --port 3000
```

Open [localhost:3000](http://localhost:3000). The development runtime creates local D1 and R2 state. To enable registration, copy [`.env.example`](.env.example) to `.env` and set `REGISTRATION_INVITE_HASH` to the SHA-256 hex hash of your own normalized invitation. Use the prefix `REN` followed by 16 randomly selected characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`. Enter the unhashed invitation on the registration form. See [administration](docs/administration.md) to enable the optional administrator account.

```sh
pnpm test
pnpm exec tsc --noEmit
pnpm build
```

The `scripts/test-*-api.mjs` scripts run against a separate local development instance and have additional fixture requirements. The browser worker regression script also needs Chrome.

## Where to start in the code

- `app/studio/` and `app/uploads/` cover adding titles, managing seasons, and tracking upload jobs.
- `app/watch/`, `app/api/hls/`, and `app/api/media/` cover playback and protected media delivery.
- `lib/convert-video.ts`, `lib/processing-queue.ts`, and `lib/upload-client.ts` cover browser conversion and upload coordination.
- `db/schema.ts` and `drizzle/` define persistent state and migrations.

This repository contains source code and synthetic test fixtures. It does not include a hosted catalog, media library, or demo credentials. See [third-party notices](public/third-party-notices.txt) for the video processing dependencies.

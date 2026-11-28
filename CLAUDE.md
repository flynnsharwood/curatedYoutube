# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Curated YouTube: a self-hosted, single-user web app that recommends videos only from a
hand-picked library (no YouTube algorithm). Videos are imported from OneTab exports
(`url | title` lines), organised into playlists, and played via YouTube embeds.

Stack: Node.js + Express 5, EJS server-rendered views, PostgreSQL via `pg`, vanilla
browser JS (no build step, no framework, no bundler). No test suite and no linter.

## Commands

```sh
npm install
npm run db:init            # apply db/schema.sql (also runs automatically on server start)
npm run dev                # node --watch server.js
npm start
npm run import -- <file>   # import a OneTab export; defaults to uploads/videos.csv
```

Config comes from `.env` (gitignored): `DATABASE_URL`, `PORT` (default 3000).

On the author's machine the app runs as the systemd service `curated-youtube`
(`deploy/curated-youtube.service`), which does **not** reload on file changes: after
editing server-side code, `sudo systemctl restart curated-youtube` is needed (sudo needs a
real terminal, so ask the user to run it). Static files in `public/` and EJS views are
read on each request and need no restart. To try server changes without touching the
service, run a second copy on another port: `PORT=3917 timeout 20 node server.js`. Note
that this also starts a second metadata worker against the same database, and that
loading `/watch/:id` records a watch in the history.

## Layout

- `server.js` — every route lives here: HTML pages and the JSON API (`/api/...`).
- `lib/db.js` — pg pool, `initSchema`, and library operations (import, soft delete,
  restore, permanent delete, the "removed videos" block list).
- `lib/onetab.js` — parses OneTab lines and extracts 11-char YouTube ids from any URL form.
- `lib/recommend.js` — weighted random sampling for the Explore page.
- `lib/metadata.js` — background worker that fills `channel_name`, `channel_id` and
  `hashtags` by parsing `ytInitialPlayerResponse` from YouTube watch pages (no API key),
  for videos with `metadata_fetched_at IS NULL`. Throttled (one video per ~2 s); backs off
  15 min on 429 / unreadable pages (`TransientError`); a video with no data is marked
  fetched with `channel_name` NULL. Call `startMetadataWorker()` after anything that adds
  videos; `fetchNow(id)` fetches one immediately (used by `/watch/:id` and the Tasks page).
  Titles are never overwritten from YouTube.
- `public/curated-youtube.user.js` — Tampermonkey userscript (add-to-library button on
  youtube.com), served by the app; uses `GET /api/videos/:id/status` and `POST /api/videos`.
- `deploy/curated-youtube.service` — systemd unit for running at boot.
- `db/schema.sql` — idempotent schema, re-run on every start.
- `views/*.ejs` — one view per page; `views/partials/nav.ejs` is the shared nav.
- `public/js/<page>.js` — per-page scripts; `context-menu.js` is the shared right-click
  "save to playlist" menu used on card grids.
- `scripts/` — CLI wrappers for init and import.

Pages: `/` Explore, `/watch/:id`, `/playlists`, `/playlists/:pid`, `/sort` (keyboard-driven
filing of videos into playlists), `/admin` Library (import, edit, Trash, removed list),
`/tasks` (live status of background work, polling `GET /api/tasks`; the activity log is
in memory in `lib/metadata.js` and resets on restart).

## Conventions and invariants

- **Schema changes go in `db/schema.sql` and must be idempotent** (`CREATE ... IF NOT EXISTS`,
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `ON CONFLICT DO NOTHING`). There is no
  migration tool; the whole file runs on every boot.
- **Deleting is layered**: `videos.deleted_at` = Trash (soft delete, restorable);
  permanent delete removes the row; `removed_videos` remembers every removal so later
  imports refuse those ids. Use the helpers in `lib/db.js` (`removeVideo`, `restoreVideo`,
  `deleteVideosForever`, `importVideos`) rather than raw SQL so the block list stays correct.
  Queries listing videos must filter `deleted_at IS NULL`.
- Playlists with `exclude_from_recommendations` hide their videos from Explore only
  (Explore search, `/?q=` and `/?channel=`, covers the whole library).
- Library search goes through `videoMatch(q, params)` in `server.js`: every word must
  match title, channel or a hashtag; `#tag` matches a hashtag exactly.
- Wrap async route handlers with `wrap(...)`. `/api/*` routes return JSON (errors as
  `{ error }`); form posts redirect, using `redirectWith(res, url, msg, warn)` for notices.
- Express 5: `req.body` is forced to `{}` by middleware when empty.
- Front-end: plain DOM, `fetch` via a small local `api()` helper per script, no
  dependencies. Thumbnails come from `https://i.ytimg.com/vi/<id>/mqdefault.jpg`.
  Prefer optimistic in-place updates with Undo over page reloads. The Sort page drives
  its player through YouTube's IFrame API (keeps one `YT.Player` and cues each video);
  other pages use plain `youtube-nocookie.com` embeds.
- There is no authentication; the app is meant for localhost. `POST /api/videos` (the
  userscript endpoint) only accepts `application/json`, so other websites can't trigger it
  without a CORS preflight, which the server never answers. Keep it that way, and don't
  add CORS headers.
- Channel links use `/?channel=<exact name>`; free-text search uses `/?q=`.
- Code style: 4-space indent, double quotes, semicolons, CommonJS `require`.

## Notes

- `links.txt` (untracked) is a large personal OneTab export — import source only, don't commit it.
- `uploads/videos.csv` is the default import file.
- Some imported titles contain HTML entities (`&quot;`, `&amp;`) from OneTab; they are
  stored as-is.
- `README.md` is written for a portfolio audience; keep its feature list in step with
  user-visible changes.
- Commits are authored solely by the user: no `Co-Authored-By` trailers.

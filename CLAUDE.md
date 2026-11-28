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

## Layout

- `server.js` — every route lives here: HTML pages and the JSON API (`/api/...`).
- `lib/db.js` — pg pool, `initSchema`, and library operations (import, soft delete,
  restore, permanent delete, the "removed videos" block list).
- `lib/onetab.js` — parses OneTab lines and extracts 11-char YouTube ids from any URL form.
- `lib/recommend.js` — weighted random sampling for the Explore page.
- `db/schema.sql` — idempotent schema, re-run on every start.
- `views/*.ejs` — one view per page; `views/partials/nav.ejs` is the shared nav.
- `public/js/<page>.js` — per-page scripts; `context-menu.js` is the shared right-click
  "save to playlist" menu used on card grids.
- `scripts/` — CLI wrappers for init and import.

Pages: `/` Explore, `/watch/:id`, `/playlists`, `/playlists/:pid`, `/sort` (keyboard-driven
filing of videos into playlists), `/admin` Library (import, edit, Trash, removed list).

## Conventions and invariants

- **Schema changes go in `db/schema.sql` and must be idempotent** (`CREATE ... IF NOT EXISTS`,
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `ON CONFLICT DO NOTHING`). There is no
  migration tool; the whole file runs on every boot.
- **Deleting is layered**: `videos.deleted_at` = Trash (soft delete, restorable);
  permanent delete removes the row; `removed_videos` remembers every removal so later
  imports refuse those ids. Use the helpers in `lib/db.js` (`removeVideo`, `restoreVideo`,
  `deleteVideosForever`, `importVideos`) rather than raw SQL so the block list stays correct.
  Queries listing videos must filter `deleted_at IS NULL`.
- Playlists with `exclude_from_recommendations` hide their videos from Explore only.
- Wrap async route handlers with `wrap(...)`. `/api/*` routes return JSON (errors as
  `{ error }`); form posts redirect, using `redirectWith(res, url, msg, warn)` for notices.
- Express 5: `req.body` is forced to `{}` by middleware when empty.
- Front-end: plain DOM, `fetch` via a small local `api()` helper per script, no
  dependencies. Thumbnails come from `https://i.ytimg.com/vi/<id>/mqdefault.jpg`.
  Prefer optimistic in-place updates with Undo over page reloads.
- Code style: 4-space indent, double quotes, semicolons, CommonJS `require`.

## Notes

- `links.txt` (untracked) is a large personal OneTab export — import source only, don't commit it.
- `uploads/videos.csv` is the default import file.

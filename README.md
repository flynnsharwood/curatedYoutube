# Curated YouTube

A self-hosted YouTube front page that only recommends videos **you** picked.
Import links (e.g. from a [OneTab](https://www.one-tab.com/) export), sort them into
playlists, and get a fresh, weighted-random mix every time you open the homepage —
no algorithm, no rabbit holes.

## Features

- **Explore** — a weighted random selection from your library. Videos you watch often
  fade out, and anything you just watched rests for a couple of days. Vote a video up or
  down (or set its weight directly) to tune how often it shows up.
- **Watch** — embedded player with weight controls, playlist membership, and remove.
- **Playlists** — create, rename, delete; add videos by pasting links or searching your
  library; hide a whole playlist from recommendations.
- **Play on YouTube** — open any playlist on youtube.com as a temporary playlist.
  YouTube limits these to 50 videos, so longer playlists are split into parts.
- **Sort** — step through unsorted (or all) videos one at a time and file them into
  playlists from the keyboard.
- **Right-click any video card** to add it to playlists.
- **Library** — bulk import, add single videos, edit titles/weights, enable/disable.
  Removed videos go to Trash and are remembered, so re-importing an old OneTab export
  won't bring back videos you already got rid of (you can allow them again).

## Requirements

- Node.js 20+ (uses `node --watch`)
- PostgreSQL

## Setup

```sh
npm install
createdb curatedyoutube           # or use an existing database
cat > .env <<'EOF'
DATABASE_URL=postgres://user:password@localhost:5432/curatedyoutube
PORT=3000
EOF
npm run db:init                   # optional: the server applies the schema on start
npm start                         # or: npm run dev
```

Then open <http://localhost:3000>.

## Importing videos

The import format is one link per line, optionally followed by ` | title` — exactly what
OneTab's "Export URLs" produces:

```
https://www.youtube.com/watch?v=dQw4w9WgXcQ | Some video title - YouTube
https://youtu.be/abcdefghijk
```

Non-YouTube lines are skipped. `watch`, `youtu.be`, `shorts`, `embed`, `live` and
`music.youtube.com` URLs are all understood.

- **From the browser:** Library → Import, or paste into a playlist's "Add videos" panel.
- **From the command line:** `npm run import -- path/to/export.txt`
  (defaults to `uploads/videos.csv`).

## Project structure

```
server.js            Express app: pages and JSON API
lib/db.js            Postgres pool and library operations
lib/onetab.js        OneTab / YouTube URL parsing
lib/recommend.js     Weighted random recommendations
db/schema.sql        Idempotent schema (applied on every start)
views/               EJS templates
public/              Stylesheet and per-page browser scripts
scripts/             CLI: init-db, import
```

## How recommendations work

Each enabled video gets a score:

```
score = weight × 1 / (1 + 0.3 × watch_count) × (1 − e^(−hours_since_last_watch / 48))
```

Up to 24 videos are then sampled without replacement in proportion to score
(Efraimidis–Spirakis), so higher-scored videos are likelier but never guaranteed.

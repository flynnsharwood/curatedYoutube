# Curated YouTube

**A personal YouTube front page that only recommends videos I picked myself.**

I save a lot of YouTube videos "for later" in browser tabs and never get back to them,
and YouTube's homepage pulls me somewhere else entirely. This app turns that backlog into
a front page of my own: it imports saved links, sorts them into playlists, and serves a
fresh, weighted-random mix from *only* that library. There's no recommendation algorithm
and no autoplay into the unknown.

> **A toy project.** It's a single-user app I run on my own machine, built to scratch an
> itch and to practise building a complete, polished product without a framework. It has
> no authentication and isn't meant to be exposed to the internet.

<!-- Screenshots: add a few images here, e.g. docs/explore.png, docs/sort.png, docs/tasks.png -->

## Highlights

- **Recommendations without an algorithm.** Explore samples from the library in
  proportion to a score, so the page changes every visit but still favours what I care
  about. Videos I've watched recently or often fade into the background.
- **Keyboard-first sorting.** The Sort page shows one video at a time. `/` searches
  playlists (or creates one), `Enter` files the video and moves on, and every action has
  Undo. Playback keys work the same as on YouTube, even after clicking into the player.
- **Search by title, channel or `#hashtag`**, from Explore and when adding videos to a
  playlist. Channel names and hashtags are fetched from YouTube in the background with no
  API key, and a live **Tasks** page shows that work as it happens.
- **One-click saving from youtube.com.** A Tampermonkey userscript adds a "+ Curated"
  button to every video page. The app serves the script itself, so installing it is one
  link.
- **Deleting never surprises you.** Removed videos go to Trash, and the app remembers
  every removal, so re-importing an old export won't bring back videos you've already
  discarded.

## Features

| Page | What it does |
|---|---|
| **Explore** `/` | 24 weighted-random picks from the library, plus a search bar for titles, channels and hashtags. Clicking a channel name lists everything from that channel. Right-click any card to save it to playlists. |
| **Watch** `/watch/:id` | Embedded player, channel and hashtags, 👍/👎 or an exact weight for how often it's recommended, playlist checkboxes, remove with Undo. |
| **Playlists** | Create, rename and delete playlists. Add videos by pasting links or by searching the library; search by channel and use "select all" to add a whole channel at once. Hide a playlist from recommendations. **Play on YouTube** opens it as a temporary playlist on youtube.com, split into parts of 50 because that's YouTube's limit. |
| **Sort** `/sort` | Go through unsorted videos (or all of them) one at a time and file them with the keyboard. Shuffle the rest of the queue with `R`. `Space`, `←`/`→` and `Shift+<`/`>` control playback the way they do on YouTube. |
| **Library** `/admin` | Bulk import, add single videos, edit titles and weights, enable or disable videos. Includes Trash and the list of removed videos, each of which can be allowed back in. |
| **Tasks** `/tasks` | Live status of the background metadata fetch: progress, the video being processed, recent results, what's next, and videos YouTube had no data for. Pause, resume, retry. |

## Tech stack

- **Node.js + Express 5**, server-rendered **EJS** views
- **PostgreSQL** via `pg`, with plain SQL and no ORM
- **Vanilla browser JavaScript**: no framework, bundler or build step, and only four
  runtime dependencies (`express`, `ejs`, `pg`, `dotenv`)
- A **Tampermonkey userscript** for the youtube.com integration
- A **systemd** unit for running it in the background at boot

## Interesting bits

**Weighted sampling.** Each enabled video gets a score:

```
score = weight × 1 / (1 + 0.3 × watch_count) × (1 − e^(−hours_since_last_watch / 48))
```

Up to 24 videos are then drawn without replacement in proportion to score, using the
Efraimidis–Spirakis method: each video gets the key `random^(1/score)` and the largest
keys win. That takes one pass and a sort, with no rejection loop. See `lib/recommend.js`.

**Metadata without an API key.** A YouTube watch page embeds a JSON object
(`ytInitialPlayerResponse`) with the channel name, channel id and full description.
`lib/metadata.js` downloads the page and pulls that object out by matching braces instead
of using a fragile regex. The video's hashtags are the ones in its title and description,
which are the ones YouTube turns into links. A background worker processes one video
about every two seconds, newest first. It treats rate-limiting and unreadable pages as
temporary and waits 15 minutes before retrying, and it marks deleted or private videos so
it doesn't try them again. Opening a video that hasn't been processed yet fetches it on
the spot.

**A schema with no migrations.** `db/schema.sql` is written to be idempotent
(`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `ON CONFLICT DO NOTHING`) and runs on every
start, which is all the migration tooling a single-user app needs.

**Layered deletes.** `deleted_at` puts a video in Trash (it can be restored), a permanent
delete removes the row, and a separate `removed_videos` table remembers every removal.
Imports check that table and refuse those videos, reporting how many times each was
refused.

**A browser extension without building an extension.** The userscript talks to the
local server through Tampermonkey's `GM_xmlhttpRequest`, which isn't bound by
youtube.com's CORS or content security policy. It works with YouTube's single-page
navigation and builds its button with plain DOM calls, because YouTube enforces Trusted
Types and rejects `innerHTML`. The endpoint it calls accepts only JSON: a page on another
site can't send a JSON request to the server without an extra permission check, and the
server never grants it, so other websites can't add videos behind the user's back.

**Playback hotkeys on an embedded player.** Clicking a YouTube embed moves keyboard focus
into a cross-origin iframe, where the page can no longer see key presses. The Sort page
takes focus back after each click, and controls the player through the IFrame API
(play/pause, seeking, speed that carries over from one video to the next).

## Running it

Requires Node.js 20+ and PostgreSQL.

```sh
npm install
createdb curatedyoutube
cat > .env <<'EOF'
DATABASE_URL=postgres://user:password@localhost:5432/curatedyoutube
PORT=3000
EOF
npm run dev        # or: npm start. The schema is applied automatically.
```

Open <http://localhost:3000>, go to **Library**, and import some links.

### Importing

One link per line, optionally followed by ` | title`. That's the format of a
[OneTab](https://www.one-tab.com/) "Export URLs" list:

```
https://www.youtube.com/watch?v=dQw4w9WgXcQ | Some video title - YouTube
https://youtu.be/abcdefghijk
```

`watch`, `youtu.be`, `shorts`, `embed`, `live` and `music.youtube.com` links are all
recognised, and other lines are skipped. You can import from Library → Import, from a
playlist's "Add videos" panel, or from the command line with
`npm run import -- path/to/export.txt`.

### Userscript

With [Tampermonkey](https://www.tampermonkey.net/) installed, open
<http://localhost:3000/curated-youtube.user.js> and click Install. If the app runs
somewhere other than `localhost:3000`, set its address under **Set Curated YouTube server
URL…** in the Tampermonkey menu.

### Start at boot (Linux)

`deploy/curated-youtube.service` is an example systemd unit. Change `User=` and the
paths to match your machine, then:

```sh
sudo ln -s "$PWD/deploy/curated-youtube.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now curated-youtube
```

## Project structure

```
server.js                  Express app: all pages and the JSON API
lib/db.js                  Postgres pool, schema setup, import / delete / restore helpers
lib/metadata.js            Background channel and hashtag fetcher and its status
lib/onetab.js              OneTab parsing and YouTube URL → video id
lib/recommend.js           Weighted random sampling
db/schema.sql              Idempotent schema, applied on every start
views/                     EJS templates (one per page, plus a shared nav)
public/js/                 Per-page browser scripts
public/curated-youtube.user.js   Tampermonkey userscript
deploy/                    systemd unit
scripts/                   CLI: init-db, import
```

## Limitations

- Single user and no login: run it on localhost or behind your own access control.
- Channel names and hashtags come from YouTube's page markup, which isn't a public API, so a
  YouTube redesign can break them. When that happens the Tasks page shows the error and the
  rest of the app keeps working.
- There are no automated tests. The project was checked by hand while it was built.

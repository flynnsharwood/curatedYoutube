require("dotenv").config({ quiet: true });

const express = require("express");
const { pool, initSchema, importVideos, removeVideo, restoreVideo, deleteVideosForever, blockedWarning } = require("./lib/db");
const { parseOneTab, extractYoutubeId, cleanTitle } = require("./lib/onetab");
const { recommend } = require("./lib/recommend");
const {
    startMetadataWorker, pauseMetadataWorker, resumeMetadataWorker, metadataStatus, fetchNow
} = require("./lib/metadata");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("view engine", "ejs");

app.use(express.urlencoded({ extended: true, limit: "5mb" }));
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); }); // Express 5 leaves body undefined when empty
app.use(express.static("public"));

// Redirect with an optional info message and an optional warning.
function redirectWith(res, url, msg, warn) {
    const q = new URLSearchParams();
    if (msg) q.set("msg", msg);
    if (warn) q.set("warn", warn);
    const qs = q.toString();
    res.redirect(qs ? `${url}?${qs}` : url);
}

// Wraps async handlers so rejected promises reach the error handler.
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

// ---- Search ----
//
// SQL condition matching videos (alias v) against a search box query. Every word must
// match the title, the channel name or a hashtag; a word starting with "#" matches
// that hashtag exactly. A bare video id matches that video. Pushes onto `params`.
const escapeLike = s => s.replace(/[\\%_]/g, "\\$&");

function videoMatch(q, params) {
    const terms = q.split(/\s+/).filter(Boolean).slice(0, 10).map(term => {
        if (term.startsWith("#") && term.length > 1) {
            params.push(term.slice(1));
            return `EXISTS (SELECT 1 FROM unnest(v.hashtags) h WHERE lower(h) = lower($${params.length}))`;
        }
        params.push(escapeLike(term));
        const p = `'%' || $${params.length} || '%'`;
        return `(v.title ILIKE ${p} OR v.channel_name ILIKE ${p}
                 OR EXISTS (SELECT 1 FROM unnest(v.hashtags) h WHERE h ILIKE ${p}))`;
    });
    params.push(q);
    return `((${terms.join(" AND ") || "FALSE"}) OR v.youtube_id = $${params.length})`;
}

const VIDEO_WITH_HISTORY = `
    SELECT v.*, COALESCE(h.watch_count, 0) AS watch_count, h.last_watched
    FROM videos v
    LEFT JOIN watch_history h USING (youtube_id)
`;

const CARD_COLUMNS = `
    v.*, COALESCE(h.watch_count, 0) AS watch_count, h.last_watched,
    COALESCE((
        SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name)
        FROM playlist_videos pv JOIN playlists p ON p.id = pv.playlist_id
        WHERE pv.youtube_id = v.youtube_id
    ), '[]') AS playlists`;

const EXPLORE_SEARCH_LIMIT = 200;

app.get("/", wrap(async (req, res) => {
    // Search covers the whole library, including videos hidden from recommendations.
    // ?q= is the search box; ?channel= (from clicking a channel name) is an exact match.
    const q = String(req.query.q || "").trim();
    const channel = String(req.query.channel || "").trim();
    if (q || channel) {
        const params = [];
        const where = channel ? (params.push(channel), `v.channel_name = $1`) : videoMatch(q, params);
        params.push(EXPLORE_SEARCH_LIMIT + 1);
        const { rows } = await pool.query(`
            SELECT ${CARD_COLUMNS}
            FROM videos v
            LEFT JOIN watch_history h USING (youtube_id)
            WHERE v.deleted_at IS NULL AND ${where}
            ORDER BY v.added_at DESC, v.title
            LIMIT $${params.length}`, params);
        return res.render("index", {
            q, channel, videos: rows.slice(0, EXPLORE_SEARCH_LIMIT), more: rows.length > EXPLORE_SEARCH_LIMIT, total: null
        });
    }

    const { rows } = await pool.query(`
        SELECT ${CARD_COLUMNS}
        FROM videos v
        LEFT JOIN watch_history h USING (youtube_id)
        WHERE v.enabled = true AND v.deleted_at IS NULL
        AND NOT EXISTS (
            SELECT 1 FROM playlist_videos pv
            JOIN playlists p ON p.id = pv.playlist_id
            WHERE pv.youtube_id = v.youtube_id AND p.exclude_from_recommendations
        )`);
    res.render("index", { q: "", channel: "", videos: recommend(rows), more: false, total: rows.length });
}));

app.get("/watch/:id", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `${VIDEO_WITH_HISTORY} WHERE v.youtube_id = $1`,
        [req.params.id]
    );
    const video = rows[0];
    if (!video) return res.status(404).send("Video not in your library.");

    // Not reached by the background fetch yet: get channel and hashtags now.
    if (!video.metadata_fetched_at) {
        const meta = await fetchNow(video.youtube_id);
        if (meta) {
            video.channel_name = meta.channel_name ?? video.channel_name;
            video.hashtags = meta.hashtags ?? video.hashtags;
        }
    }

    await pool.query(
        `INSERT INTO watch_history (youtube_id, watch_count, last_watched)
         VALUES ($1, 1, NOW())
         ON CONFLICT (youtube_id) DO UPDATE
         SET watch_count = watch_history.watch_count + 1,
             last_watched = NOW()`,
        [video.youtube_id]
    );

    const playlists = await playlistsFor(video.youtube_id);

    res.render("watch", { video, playlists });
}));

// ---- JSON API used by the homepage and video page ----

// Every playlist, flagged with whether it contains the given video.
async function playlistsFor(youtubeId) {
    const { rows } = await pool.query(
        `SELECT p.id, p.name, p.exclude_from_recommendations,
                EXISTS (SELECT 1 FROM playlist_videos pv
                        WHERE pv.playlist_id = p.id AND pv.youtube_id = $1) AS has_video
         FROM playlists p
         ORDER BY p.name`,
        [youtubeId]
    );
    return rows;
}

app.get("/api/videos/:id/playlists", wrap(async (req, res) => {
    res.json(await playlistsFor(req.params.id));
}));

async function videoExists(id) {
    const { rowCount } = await pool.query(`SELECT 1 FROM videos WHERE youtube_id = $1`, [id]);
    return rowCount > 0;
}

app.post("/api/videos/:id/remove", wrap(async (req, res) => {
    const ok = await removeVideo(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
}));

app.post("/api/videos/:id/restore", wrap(async (req, res) => {
    const ok = await restoreVideo(req.params.id);
    res.status(ok ? 200 : 404).json({ ok });
}));

// ---- Used by the browser userscript (public/curated-youtube.user.js) ----

// Where a video stands: "library", "removed" (Trash or block list) or "absent".
async function videoStatus(id) {
    const { rows: [video] } = await pool.query(
        `SELECT title, deleted_at FROM videos WHERE youtube_id = $1`, [id]);
    if (video && !video.deleted_at) return { status: "library", title: video.title };
    const { rows: [removed] } = await pool.query(
        `SELECT title FROM removed_videos WHERE youtube_id = $1`, [id]);
    if (removed || video) return { status: "removed", title: (removed || video).title };
    return { status: "absent" };
}

app.get("/api/videos/:id/status", wrap(async (req, res) => {
    res.json(await videoStatus(req.params.id));
}));

// Body: { url | youtube_id, title?, force? }. force re-allows a video removed earlier.
// Only JSON is accepted: a cross-site page can't send that without a CORS preflight,
// which this server never answers, so other websites can't add videos behind your back.
app.post("/api/videos", wrap(async (req, res) => {
    if (!req.is("application/json")) return res.status(415).json({ error: "Send JSON." });
    const id = extractYoutubeId(String(req.body.url || "")) ||
        (/^[A-Za-z0-9_-]{11}$/.test(req.body.youtube_id || "") ? req.body.youtube_id : null);
    if (!id) return res.status(400).json({ error: "Not a YouTube video." });

    if (req.body.force) await restoreVideo(id);
    const title = cleanTitle(String(req.body.title || "")) || id;
    const { added, blocked } = await importVideos([{ youtube_id: id, title }]);
    if (blocked.length) return res.status(409).json({ error: "You removed this video before.", status: "removed" });
    if (added) startMetadataWorker();
    res.status(added ? 201 : 200).json({ ...(await videoStatus(id)), added: added > 0 });
}));

// Body: { vote: "up" | "down" } or { weight: number }
const VOTE_FACTOR = 1.25;
app.post("/api/videos/:id/weight", wrap(async (req, res) => {
    const { vote, weight } = req.body || {};
    let sql, param;
    if (vote === "up" || vote === "down") {
        sql = `recommendation_weight * $2`;
        param = vote === "up" ? VOTE_FACTOR : 1 / VOTE_FACTOR;
    } else {
        const w = Number(weight);
        if (!Number.isFinite(w) || w < 0) return res.status(400).json({ error: "weight must be a number ≥ 0" });
        sql = `$2`;
        param = w;
    }
    const { rows } = await pool.query(
        `UPDATE videos
         SET recommendation_weight = ROUND((${sql})::numeric, 3)
         WHERE youtube_id = $1
         RETURNING recommendation_weight`,
        [req.params.id, param]
    );
    if (!rows[0]) return res.status(404).json({ error: "not found" });
    res.json({ weight: rows[0].recommendation_weight });
}));

// Body: { name, youtube_id? } — creates the playlist (or reuses one with that name) and optionally adds a video.
app.post("/api/playlists", wrap(async (req, res) => {
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ error: "name required" });
    const { rows } = await pool.query(
        `INSERT INTO playlists (name) VALUES ($1)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name`,
        [name]
    );
    const playlist = rows[0];
    if (req.body.youtube_id && await videoExists(req.body.youtube_id)) {
        await pool.query(
            `INSERT INTO playlist_videos (playlist_id, youtube_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [playlist.id, req.body.youtube_id]
        );
    }
    res.json(playlist);
}));

// Library search (title, channel, hashtags) for the playlist page's "add from library" box.
// Videos already in the playlist (and ones in Trash) are left out.
const SEARCH_LIMIT = 50;
app.get("/api/videos/search", wrap(async (req, res) => {
    const q = String(req.query.q || "").trim();
    if (!q) return res.json({ videos: [], more: false });
    const params = [Number(req.query.playlist) || 0, SEARCH_LIMIT + 1];
    const where = videoMatch(q, params);
    const { rows } = await pool.query(
        `SELECT v.youtube_id, v.title, v.channel_name
         FROM videos v
         WHERE v.deleted_at IS NULL
           AND ${where}
           AND NOT EXISTS (SELECT 1 FROM playlist_videos pv
                           WHERE pv.playlist_id = $1 AND pv.youtube_id = v.youtube_id)
         ORDER BY v.channel_name NULLS LAST, v.title
         LIMIT $2`,
        params
    );
    res.json({ videos: rows.slice(0, SEARCH_LIMIT), more: rows.length > SEARCH_LIMIT });
}));

// Bulk add/remove for the playlist page. Body: { ids: [youtube_id, ...] }
function idList(body) {
    return Array.isArray(body.ids) ? body.ids.filter(x => typeof x === "string").slice(0, 1000) : [];
}

app.post("/api/playlists/:pid/videos/add", wrap(async (req, res) => {
    const { rowCount } = await pool.query(
        `INSERT INTO playlist_videos (playlist_id, youtube_id)
         SELECT $1, youtube_id FROM videos WHERE youtube_id = ANY($2)
         ON CONFLICT DO NOTHING`,
        [req.params.pid, idList(req.body)]
    );
    res.json({ added: rowCount });
}));

app.post("/api/playlists/:pid/videos/remove", wrap(async (req, res) => {
    const { rowCount } = await pool.query(
        `DELETE FROM playlist_videos WHERE playlist_id = $1 AND youtube_id = ANY($2)`,
        [req.params.pid, idList(req.body)]
    );
    res.json({ removed: rowCount });
}));

app.put("/api/playlists/:pid/videos/:id", wrap(async (req, res) => {
    await pool.query(
        `INSERT INTO playlist_videos (playlist_id, youtube_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [req.params.pid, req.params.id]
    );
    res.json({ ok: true });
}));

app.delete("/api/playlists/:pid/videos/:id", wrap(async (req, res) => {
    await pool.query(
        `DELETE FROM playlist_videos WHERE playlist_id = $1 AND youtube_id = $2`,
        [req.params.pid, req.params.id]
    );
    res.json({ ok: true });
}));

// ---- Playlists ----

app.get("/playlists", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `SELECT p.id, p.name, p.exclude_from_recommendations,
                COUNT(v.youtube_id)::int AS count,
                (ARRAY_AGG(v.youtube_id ORDER BY pv.added_at DESC)
                    FILTER (WHERE v.youtube_id IS NOT NULL))[1] AS cover
         FROM playlists p
         LEFT JOIN playlist_videos pv ON pv.playlist_id = p.id
         LEFT JOIN videos v ON v.youtube_id = pv.youtube_id AND v.deleted_at IS NULL
         GROUP BY p.id
         ORDER BY p.name`
    );
    res.render("playlists", { playlists: rows });
}));

app.post("/playlists", wrap(async (req, res) => {
    const name = (req.body.name || "").trim();
    if (name) await pool.query(`INSERT INTO playlists (name) VALUES ($1) ON CONFLICT DO NOTHING`, [name]);
    res.redirect("/playlists");
}));

app.get("/playlists/:pid", wrap(async (req, res) => {
    const { rows: [playlist] } = await pool.query(`SELECT * FROM playlists WHERE id = $1`, [req.params.pid]);
    if (!playlist) return res.status(404).send("Playlist not found.");
    const { rows: videos } = await pool.query(
        `SELECT v.* FROM playlist_videos pv
         JOIN videos v USING (youtube_id)
         WHERE pv.playlist_id = $1 AND v.deleted_at IS NULL
         ORDER BY pv.added_at`,
        [playlist.id]
    );
    res.render("playlist", { playlist, videos, message: req.query.msg || null, warning: req.query.warn || null });
}));

// Paste one or more links (OneTab "url | title" lines or bare URLs).
// New videos are added to the library too. Videos you removed before are refused.
app.post("/playlists/:pid/add", wrap(async (req, res) => {
    const pid = req.params.pid;
    const { rows: [playlist] } = await pool.query(`SELECT id FROM playlists WHERE id = $1`, [pid]);
    if (!playlist) return res.status(404).send("Playlist not found.");

    const { videos, skipped } = parseOneTab(req.body.links || "");
    const { added: newToLibrary, blocked, accepted } = await importVideos(videos);
    if (newToLibrary) startMetadataWorker();

    const { rowCount: addedToPlaylist } = await pool.query(
        `INSERT INTO playlist_videos (playlist_id, youtube_id)
         SELECT $1, youtube_id FROM videos
         WHERE youtube_id = ANY($2::text[]) AND deleted_at IS NULL
         ON CONFLICT DO NOTHING`,
        [pid, accepted]
    );

    const parts = [`Added ${addedToPlaylist} to this playlist`];
    if (accepted.length > addedToPlaylist) parts.push(`${accepted.length - addedToPlaylist} already here`);
    if (newToLibrary) parts.push(`${newToLibrary} new to your library`);
    if (skipped.length) parts.push(`${skipped.length} non-YouTube line(s) skipped`);
    redirectWith(res, `/playlists/${pid}`, parts.join(", ") + ".", blockedWarning(blocked));
}));

app.post("/playlists/:pid/exclude", wrap(async (req, res) => {
    await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = $2 WHERE id = $1`,
        [req.params.pid, req.body.exclude === "on"]
    );
    res.redirect(`/playlists/${req.params.pid}`);
}));

// JSON toggles for the playlists page. Body: { exclude: true|false }
app.post("/api/playlists/:pid/exclude", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = $2 WHERE id = $1
         RETURNING exclude_from_recommendations AS exclude`,
        [req.params.pid, req.body.exclude === true]
    );
    if (!rows[0]) return res.status(404).json({ error: "not found" });
    res.json(rows[0]);
}));

// Both return the ids that changed, so the page can undo exactly those.
app.post("/api/playlists/unhide-all", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = FALSE
         WHERE exclude_from_recommendations RETURNING id`);
    res.json({ ids: rows.map(r => r.id) });
}));

app.post("/api/playlists/hide-all", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = TRUE
         WHERE NOT exclude_from_recommendations RETURNING id`);
    res.json({ ids: rows.map(r => r.id) });
}));

// Undo for the two above. Body: { ids: [playlist id, ...], exclude: true|false }
app.post("/api/playlists/set-hidden", wrap(async (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.filter(Number.isInteger).slice(0, 10000) : [];
    const { rows } = await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = $2
         WHERE id = ANY($1::int[]) RETURNING id`,
        [ids, req.body.exclude === true]);
    res.json({ ids: rows.map(r => r.id) });
}));

app.post("/playlists/:pid/rename", wrap(async (req, res) => {
    const name = (req.body.name || "").trim();
    if (name) {
        await pool.query(`UPDATE playlists SET name = $2 WHERE id = $1`, [req.params.pid, name])
            .catch(err => { if (err.code !== "23505") throw err; }); // ignore duplicate name
    }
    res.redirect(`/playlists/${req.params.pid}`);
}));

app.post("/playlists/:pid/delete", wrap(async (req, res) => {
    await pool.query(`DELETE FROM playlists WHERE id = $1`, [req.params.pid]);
    res.redirect("/playlists");
}));

// ---- Sort: step through videos and file them into playlists ----

app.get("/sort", wrap(async (req, res) => {
    const mode = req.query.mode === "all" ? "all" : "unsorted";
    const { rows: queue } = await pool.query(
        `SELECT v.youtube_id, v.title, v.channel_name
         FROM videos v
         WHERE v.deleted_at IS NULL
           ${mode === "unsorted" ? "AND NOT EXISTS (SELECT 1 FROM playlist_videos pv WHERE pv.youtube_id = v.youtube_id)" : ""}
         ORDER BY v.added_at DESC, v.title`
    );
    const { rows: playlists } = await pool.query(
        `SELECT id, name, exclude_from_recommendations FROM playlists ORDER BY name`);
    res.render("sort", { mode, queue, playlists });
}));

// ---- Background tasks ----

app.get("/tasks", wrap(async (req, res) => {
    res.render("tasks", { status: await metadataStatus({ detailed: true }) });
}));

app.get("/api/tasks", wrap(async (req, res) => {
    res.json({ metadata: await metadataStatus({ detailed: true }) });
}));

app.post("/api/tasks/metadata/pause", wrap(async (req, res) => {
    pauseMetadataWorker();
    res.json({ metadata: await metadataStatus({ detailed: true }) });
}));

app.post("/api/tasks/metadata/resume", wrap(async (req, res) => {
    resumeMetadataWorker();
    res.json({ metadata: await metadataStatus({ detailed: true }) });
}));

// Fetch one video's channel and hashtags again (e.g. one that came back with no data).
app.post("/api/tasks/metadata/:id/fetch", wrap(async (req, res) => {
    const meta = await fetchNow(req.params.id, 10000, "manual");
    if (!meta) return res.status(502).json({ error: "YouTube didn't answer in time. It'll be retried in the background." });
    res.json({ channel_name: meta.channel_name || null, hashtags: meta.hashtags || [] });
}));

// ---- Library management ----

app.get("/admin", wrap(async (req, res) => {
    const { rows } = await pool.query(`${VIDEO_WITH_HISTORY} ORDER BY v.added_at DESC, v.title`);
    res.render("admin", {
        metadata: await metadataStatus(),
        videos: rows.filter(v => !v.deleted_at),
        trash: rows.filter(v => v.deleted_at).sort((a, b) => b.deleted_at - a.deleted_at),
        removed: (await pool.query(
            `SELECT r.*, (v.youtube_id IS NOT NULL) AS in_trash
             FROM removed_videos r LEFT JOIN videos v USING (youtube_id)
             ORDER BY r.last_attempt_at DESC NULLS LAST, r.removed_at DESC`
        )).rows,
        message: req.query.msg || null,
        warning: req.query.warn || null
    });
}));

app.post("/admin/:id/restore", wrap(async (req, res) => {
    await restoreVideo(req.params.id);
    res.redirect("/admin#trash");
}));

app.post("/admin/trash/empty", wrap(async (req, res) => {
    await deleteVideosForever(`deleted_at IS NOT NULL`, []);
    res.redirect("/admin#trash");
}));

app.post("/admin/import", wrap(async (req, res) => {
    const { videos, skipped } = parseOneTab(req.body.links || "");
    const { added, existing, blocked } = await importVideos(videos);
    if (added) startMetadataWorker();
    const msg = `Added ${added}, already present ${existing}, skipped ${skipped.length} non-YouTube line(s).`;
    redirectWith(res, "/admin", msg, blockedWarning(blocked));
}));

app.post("/admin/add", wrap(async (req, res) => {
    const id = extractYoutubeId(req.body.url || "");
    if (!id) return res.redirect(`/admin?msg=${encodeURIComponent("Not a YouTube video URL.")}`);
    const { added, blocked } = await importVideos([{ youtube_id: id, title: (req.body.title || "").trim() || id }]);
    if (added) startMetadataWorker();
    redirectWith(res, "/admin", null, blockedWarning(blocked));
}));

app.post("/admin/:id/update", wrap(async (req, res) => {
    const weight = Math.max(0, parseFloat(req.body.weight));
    await pool.query(
        `UPDATE videos
         SET enabled = $2,
             recommendation_weight = COALESCE($3, recommendation_weight),
             title = COALESCE(NULLIF($4, ''), title)
         WHERE youtube_id = $1`,
        [req.params.id, req.body.enabled === "on", Number.isFinite(weight) ? weight : null, (req.body.title || "").trim()]
    );
    res.redirect("/admin");
}));

app.post("/admin/:id/delete", wrap(async (req, res) => {
    await deleteVideosForever(`youtube_id = $1`, [req.params.id]);
    res.redirect("/admin");
}));

// Take a video off the removed list so it can be imported again.
// If it's still in Trash, it's restored too.
app.post("/admin/removed/:id/allow", wrap(async (req, res) => {
    await restoreVideo(req.params.id);
    res.redirect("/admin#removed");
}));

app.use((err, req, res, next) => {
    // 22P02: malformed id in URL; 23503: referenced playlist/video doesn't exist
    if (err.code === "22P02" || err.code === "23503") {
        return req.path.startsWith("/api/") ? res.status(404).json({ error: "not found" }) : res.status(404).send("Not found.");
    }
    console.error(err);
    if (req.path.startsWith("/api/")) return res.status(500).json({ error: err.message });
    res.status(500).send("Something went wrong: " + err.message);
});

initSchema()
    .then(() => {
        app.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}`));
        startMetadataWorker();
    })
    .catch(err => {
        console.error("Could not initialise database:", err.message);
        process.exit(1);
    });

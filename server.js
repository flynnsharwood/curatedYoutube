require("dotenv").config({ quiet: true });

const express = require("express");
const { pool, initSchema, importVideos } = require("./lib/db");
const { parseOneTab, extractYoutubeId } = require("./lib/onetab");
const { recommend } = require("./lib/recommend");

const app = express();
const PORT = process.env.PORT || 3000;

app.set("view engine", "ejs");

app.use(express.urlencoded({ extended: true, limit: "5mb" }));
app.use(express.json());
app.use((req, res, next) => { req.body ??= {}; next(); }); // Express 5 leaves body undefined when empty
app.use(express.static("public"));

// Wraps async handlers so rejected promises reach the error handler.
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

const VIDEO_WITH_HISTORY = `
    SELECT v.*, COALESCE(h.watch_count, 0) AS watch_count, h.last_watched
    FROM videos v
    LEFT JOIN watch_history h USING (youtube_id)
`;

app.get("/", wrap(async (req, res) => {
    const { rows } = await pool.query(`${VIDEO_WITH_HISTORY} WHERE v.enabled = true AND v.deleted_at IS NULL
        AND NOT EXISTS (
            SELECT 1 FROM playlist_videos pv
            JOIN playlists p ON p.id = pv.playlist_id
            WHERE pv.youtube_id = v.youtube_id AND p.exclude_from_recommendations
        )`);
    res.render("index", { videos: recommend(rows), total: rows.length });
}));

app.get("/watch/:id", wrap(async (req, res) => {
    const { rows } = await pool.query(
        `${VIDEO_WITH_HISTORY} WHERE v.youtube_id = $1`,
        [req.params.id]
    );
    const video = rows[0];
    if (!video) return res.status(404).send("Video not in your library.");

    await pool.query(
        `INSERT INTO watch_history (youtube_id, watch_count, last_watched)
         VALUES ($1, 1, NOW())
         ON CONFLICT (youtube_id) DO UPDATE
         SET watch_count = watch_history.watch_count + 1,
             last_watched = NOW()`,
        [video.youtube_id]
    );

    const { rows: playlists } = await pool.query(
        `SELECT p.id, p.name, p.exclude_from_recommendations,
                EXISTS (SELECT 1 FROM playlist_videos pv
                        WHERE pv.playlist_id = p.id AND pv.youtube_id = $1) AS has_video
         FROM playlists p
         ORDER BY p.name`,
        [video.youtube_id]
    );

    res.render("watch", { video, playlists });
}));

// ---- JSON API used by the homepage and video page ----

async function videoExists(id) {
    const { rowCount } = await pool.query(`SELECT 1 FROM videos WHERE youtube_id = $1`, [id]);
    return rowCount > 0;
}

app.post("/api/videos/:id/remove", wrap(async (req, res) => {
    const { rowCount } = await pool.query(
        `UPDATE videos SET deleted_at = NOW() WHERE youtube_id = $1`, [req.params.id]);
    res.status(rowCount ? 200 : 404).json({ ok: rowCount > 0 });
}));

app.post("/api/videos/:id/restore", wrap(async (req, res) => {
    const { rowCount } = await pool.query(
        `UPDATE videos SET deleted_at = NULL WHERE youtube_id = $1`, [req.params.id]);
    res.status(rowCount ? 200 : 404).json({ ok: rowCount > 0 });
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

// Library search for the playlist page's "add from library" box.
app.get("/api/videos/search", wrap(async (req, res) => {
    const q = String(req.query.q || "").trim();
    if (!q) return res.json([]);
    const { rows } = await pool.query(
        `SELECT v.youtube_id, v.title,
                EXISTS (SELECT 1 FROM playlist_videos pv
                        WHERE pv.playlist_id = $2 AND pv.youtube_id = v.youtube_id) AS in_playlist
         FROM videos v
         WHERE v.deleted_at IS NULL
           AND (v.title ILIKE '%' || $1 || '%' OR v.youtube_id = $1)
         ORDER BY v.title
         LIMIT 20`,
        [q.replace(/[\\%_]/g, "\\$&"), Number(req.query.playlist) || 0]
    );
    res.json(rows);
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
    res.render("playlist", { playlist, videos, message: req.query.msg || null });
}));

// Paste one or more links (OneTab "url | title" lines or bare URLs).
// New videos are added to the library; videos in Trash are restored.
app.post("/playlists/:pid/add", wrap(async (req, res) => {
    const pid = req.params.pid;
    const { rows: [playlist] } = await pool.query(`SELECT id FROM playlists WHERE id = $1`, [pid]);
    if (!playlist) return res.status(404).send("Playlist not found.");

    const { videos, skipped } = parseOneTab(req.body.links || "");
    const { added: newToLibrary } = await importVideos(videos);
    const ids = videos.map(v => v.youtube_id);

    const { rowCount: restored } = await pool.query(
        `UPDATE videos SET deleted_at = NULL WHERE youtube_id = ANY($1) AND deleted_at IS NOT NULL`, [ids]);
    const { rowCount: addedToPlaylist } = await pool.query(
        `INSERT INTO playlist_videos (playlist_id, youtube_id)
         SELECT $1, UNNEST($2::text[])
         ON CONFLICT DO NOTHING`,
        [pid, ids]
    );

    const parts = [`Added ${addedToPlaylist} to this playlist`];
    if (ids.length > addedToPlaylist) parts.push(`${ids.length - addedToPlaylist} already here`);
    if (newToLibrary) parts.push(`${newToLibrary} new to your library`);
    if (restored) parts.push(`${restored} restored from Trash`);
    if (skipped.length) parts.push(`${skipped.length} non-YouTube line(s) skipped`);
    res.redirect(`/playlists/${pid}?msg=${encodeURIComponent(parts.join(", ") + ".")}`);
}));

app.post("/playlists/:pid/exclude", wrap(async (req, res) => {
    await pool.query(
        `UPDATE playlists SET exclude_from_recommendations = $2 WHERE id = $1`,
        [req.params.pid, req.body.exclude === "on"]
    );
    res.redirect(`/playlists/${req.params.pid}`);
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

// ---- Library management ----

app.get("/admin", wrap(async (req, res) => {
    const { rows } = await pool.query(`${VIDEO_WITH_HISTORY} ORDER BY v.added_at DESC, v.title`);
    res.render("admin", {
        videos: rows.filter(v => !v.deleted_at),
        trash: rows.filter(v => v.deleted_at).sort((a, b) => b.deleted_at - a.deleted_at),
        message: req.query.msg || null
    });
}));

app.post("/admin/:id/restore", wrap(async (req, res) => {
    await pool.query(`UPDATE videos SET deleted_at = NULL WHERE youtube_id = $1`, [req.params.id]);
    res.redirect("/admin#trash");
}));

app.post("/admin/trash/empty", wrap(async (req, res) => {
    await pool.query(`DELETE FROM videos WHERE deleted_at IS NOT NULL`);
    res.redirect("/admin#trash");
}));

app.post("/admin/import", wrap(async (req, res) => {
    const { videos, skipped } = parseOneTab(req.body.links || "");
    const { added, existing } = await importVideos(videos);
    const msg = `Added ${added}, already present ${existing}, skipped ${skipped.length} non-YouTube line(s).`;
    res.redirect(`/admin?msg=${encodeURIComponent(msg)}`);
}));

app.post("/admin/add", wrap(async (req, res) => {
    const id = extractYoutubeId(req.body.url || "");
    if (!id) return res.redirect(`/admin?msg=${encodeURIComponent("Not a YouTube video URL.")}`);
    await importVideos([{ youtube_id: id, title: (req.body.title || "").trim() || id }]);
    res.redirect("/admin");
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
    await pool.query(`DELETE FROM videos WHERE youtube_id = $1`, [req.params.id]);
    res.redirect("/admin");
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
    })
    .catch(err => {
        console.error("Could not initialise database:", err.message);
        process.exit(1);
    });

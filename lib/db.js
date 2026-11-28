require("dotenv").config({ quiet: true });

const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

async function initSchema() {
    const sql = fs.readFileSync(path.join(__dirname, "..", "db", "schema.sql"), "utf8");
    await pool.query(sql);
}

// Inserts new videos; existing ones keep their settings (title is not overwritten).
// Videos you previously removed are refused: they're returned in `blocked`
// and their attempt counter is bumped.
async function importVideos(videos) {
    const ids = videos.map(v => v.youtube_id);
    const { rows: blocked } = await pool.query(
        `UPDATE removed_videos
         SET attempt_count = attempt_count + 1, last_attempt_at = NOW()
         WHERE youtube_id = ANY($1)
         RETURNING youtube_id, title, removed_at, attempt_count`,
        [ids]
    );
    const blockedIds = new Set(blocked.map(b => b.youtube_id));

    let added = 0, existing = 0;
    for (const v of videos) {
        if (blockedIds.has(v.youtube_id)) continue;
        const r = await pool.query(
            `INSERT INTO videos (youtube_id, title)
             VALUES ($1, $2)
             ON CONFLICT (youtube_id) DO NOTHING`,
            [v.youtube_id, v.title]
        );
        if (r.rowCount) added++;
        else existing++;
    }
    return { added, existing, blocked, accepted: ids.filter(id => !blockedIds.has(id)) };
}

// Soft delete (to Trash) and remember the removal.
async function removeVideo(youtubeId) {
    const { rows } = await pool.query(
        `UPDATE videos SET deleted_at = COALESCE(deleted_at, NOW())
         WHERE youtube_id = $1 RETURNING title, deleted_at`,
        [youtubeId]
    );
    if (!rows[0]) return false;
    await pool.query(
        `INSERT INTO removed_videos (youtube_id, title, removed_at) VALUES ($1, $2, $3)
         ON CONFLICT (youtube_id) DO NOTHING`,
        [youtubeId, rows[0].title, rows[0].deleted_at]
    );
    return true;
}

// Undo a removal: back out of Trash and off the removed list.
async function restoreVideo(youtubeId) {
    const { rowCount } = await pool.query(
        `UPDATE videos SET deleted_at = NULL WHERE youtube_id = $1`, [youtubeId]);
    await pool.query(`DELETE FROM removed_videos WHERE youtube_id = $1`, [youtubeId]);
    return rowCount > 0;
}

// Permanent delete. The removal is still remembered.
async function deleteVideosForever(whereSql, params) {
    await pool.query(
        `INSERT INTO removed_videos (youtube_id, title, removed_at)
         SELECT youtube_id, title, COALESCE(deleted_at, NOW()) FROM videos WHERE ${whereSql}
         ON CONFLICT (youtube_id) DO NOTHING`,
        params
    );
    const { rowCount } = await pool.query(`DELETE FROM videos WHERE ${whereSql}`, params);
    return rowCount;
}

// Human-readable warning for blocked imports, or null.
function blockedWarning(blocked) {
    if (!blocked.length) return null;
    const names = blocked.slice(0, 5).map(b => `“${b.title}”`).join(", ");
    const more = blocked.length > 5 ? ` and ${blocked.length - 5} more` : "";
    return `⚠ Not added — you removed ${blocked.length === 1 ? "this video" : `these ${blocked.length} videos`} before: ${names}${more}. ` +
        `To allow ${blocked.length === 1 ? "it" : "them"} again, use “Removed videos” in the Library.`;
}

module.exports = { pool, initSchema, importVideos, removeVideo, restoreVideo, deleteVideosForever, blockedWarning };

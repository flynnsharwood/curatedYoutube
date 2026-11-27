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
async function importVideos(videos) {
    let added = 0;
    for (const v of videos) {
        const r = await pool.query(
            `INSERT INTO videos (youtube_id, title)
             VALUES ($1, $2)
             ON CONFLICT (youtube_id) DO NOTHING`,
            [v.youtube_id, v.title]
        );
        added += r.rowCount;
    }
    return { added, existing: videos.length - added };
}

module.exports = { pool, initSchema, importVideos };

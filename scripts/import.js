// Usage: npm run import -- [file]   (defaults to uploads/videos.csv)
// File format: OneTab export, one "url | title" per line.

const fs = require("fs");
const path = require("path");
const { parseOneTab } = require("../lib/onetab");
const { pool, initSchema, importVideos } = require("../lib/db");

async function main() {
    const file = process.argv[2] || path.join(__dirname, "..", "uploads", "videos.csv");
    const text = fs.readFileSync(file, "utf8");
    const { videos, skipped } = parseOneTab(text);

    await initSchema();
    const { added, existing, blocked } = await importVideos(videos);

    console.log(`Parsed ${videos.length} YouTube videos from ${file}`);
    console.log(`  added: ${added}, already present: ${existing}, skipped non-YouTube lines: ${skipped.length}`);
    for (const s of skipped) console.log(`  skipped: ${s}`);

    if (blocked.length) {
        console.warn(`\n⚠ ${blocked.length} video(s) NOT added because you removed them before:`);
        for (const b of blocked) {
            console.warn(`  https://youtu.be/${b.youtube_id} | ${b.title}  (removed ${new Date(b.removed_at).toLocaleDateString()}, blocked ${b.attempt_count}×)`);
        }
        console.warn(`  To allow one again, use "Removed videos" in the Library (/admin).`);
    }
}

main()
    .catch(err => {
        console.error(err.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());

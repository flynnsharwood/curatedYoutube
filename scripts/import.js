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
    const { added, existing } = await importVideos(videos);

    console.log(`Parsed ${videos.length} YouTube videos from ${file}`);
    console.log(`  added: ${added}, already present: ${existing}, skipped non-YouTube lines: ${skipped.length}`);
    for (const s of skipped) console.log(`  skipped: ${s}`);
}

main()
    .catch(err => {
        console.error(err.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());

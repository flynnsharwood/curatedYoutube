// Channel name and hashtags for each video, fetched from YouTube without an API key.
//
// The watch page embeds `ytInitialPlayerResponse`, whose videoDetails carry the
// channel (author, channelId), the real title and the full description. YouTube
// links every #hashtag in the title and description, so those are the video's
// official hashtags (the ones shown above the title are the first of these).
//
// A background worker fills in videos whose metadata_fetched_at is NULL, one at a
// time with a pause between requests, and backs off if YouTube starts refusing.

const { pool } = require("./db");

const DELAY_MS = 1500;               // between videos
const BACKOFF_MS = 15 * 60 * 1000;   // after YouTube refuses or the network is down
const HEADERS = {
    "Accept-Language": "en-US,en;q=0.9",
    "Cookie": "SOCS=CAI; CONSENT=YES+", // skip the EU cookie-consent interstitial
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0"
};

class TransientError extends Error {}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// "#Tag" occurrences, deduplicated case-insensitively, without the "#", in order.
function extractHashtags(...texts) {
    const seen = new Map();
    for (const text of texts) {
        for (const [, tag] of String(text || "").matchAll(/(?:^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu)) {
            const key = tag.toLowerCase();
            if (!seen.has(key)) seen.set(key, tag);
        }
    }
    return [...seen.values()];
}

// The JSON object literal that starts at `start`, found by matching braces
// (respecting strings), so we don't depend on what follows it in the page.
function readJsonObject(text, start) {
    let depth = 0, inString = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === "\\") i++;
            else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === "{") depth++;
        else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
    throw new Error("unterminated JSON");
}

function playerResponse(html) {
    const at = html.search(/ytInitialPlayerResponse\s*=\s*\{/);
    if (at === -1) return null;
    try {
        return readJsonObject(html, html.indexOf("{", at));
    } catch {
        return null;
    }
}

// Fallback for videos whose watch page has no details (e.g. some restricted ones).
async function fromOembed(id) {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
    const res = await fetch(url, { headers: HEADERS });
    if (res.status === 429 || res.status >= 500) throw new TransientError(`oEmbed HTTP ${res.status}`);
    if (!res.ok) return null; // private / deleted
    const data = await res.json();
    return { channel_name: data.author_name || null, channel_id: null, hashtags: extractHashtags(data.title) };
}

// { channel_name, channel_id, hashtags } or null when YouTube has nothing for the id.
// Throws TransientError when it's worth trying again later.
async function fetchMetadata(id) {
    let res;
    try {
        res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}&hl=en`, { headers: HEADERS });
    } catch (err) {
        throw new TransientError(err.message);
    }
    if (res.status === 429 || res.status >= 500 || /\/sorry\//.test(res.url)) {
        throw new TransientError(`YouTube HTTP ${res.status}`);
    }
    const pr = playerResponse(await res.text());
    const d = pr?.videoDetails;
    if (d?.author) {
        return {
            channel_name: d.author,
            channel_id: d.channelId || null,
            hashtags: extractHashtags(d.title, d.shortDescription)
        };
    }
    // A normal page that we couldn't read means YouTube changed something or is
    // serving an interstitial; an unplayable video just has no details.
    if (!pr) throw new TransientError("no player response in watch page");
    return fromOembed(id);
}

async function saveMetadata(id, meta) {
    await pool.query(
        `UPDATE videos
         SET channel_name = COALESCE($2, channel_name),
             channel_id = COALESCE($3, channel_id),
             hashtags = COALESCE($4, hashtags),
             metadata_fetched_at = NOW()
         WHERE youtube_id = $1`,
        [id, meta?.channel_name ?? null, meta?.channel_id ?? null, meta?.hashtags ?? null]
    );
}

// ---- Background worker ----
//
// It keeps an in-memory activity log (the current video, recent results, backoff)
// for the Tasks page. That log starts empty on every server start; the database
// columns are the durable record.

const RECENT_MAX = 100;

const worker = {
    state: "idle",       // idle | running | waiting (backing off) | paused
    current: null,       // { youtube_id, title, source, started_at }
    retryAt: null,       // when a backoff ends
    lastError: null,
    startedAt: new Date(),
    stats: { found: 0, noData: 0, retries: 0 }, // since server start
    recent: []           // newest first
};
let looping = false;
let retryTimer = null;

function record(video, source, result, extra = {}) {
    worker.recent.unshift({
        youtube_id: video.youtube_id,
        title: video.title,
        source,
        result,          // found | no_data | retry
        at: new Date(),
        ...extra
    });
    worker.recent.length = Math.min(worker.recent.length, RECENT_MAX);
}

// Fetch + save one video, logging the outcome. Throws TransientError on a retryable failure.
async function processVideo(video, source) {
    const started = Date.now();
    worker.current = { ...video, source, started_at: new Date(started) };
    try {
        const meta = await fetchMetadata(video.youtube_id);
        await saveMetadata(video.youtube_id, meta);
        const ms = Date.now() - started;
        if (meta?.channel_name) {
            worker.stats.found++;
            record(video, source, "found", { ms, channel_name: meta.channel_name, hashtags: meta.hashtags });
        } else {
            worker.stats.noData++;
            record(video, source, "no_data", { ms });
        }
        return meta || {};
    } catch (err) {
        worker.stats.retries++;
        record(video, source, "retry", { ms: Date.now() - started, error: err.message });
        throw err;
    } finally {
        if (worker.current?.youtube_id === video.youtube_id) worker.current = null;
    }
}

function scheduleRetry(message) {
    worker.lastError = message;
    if (worker.state === "paused") return;
    worker.state = "waiting";
    worker.retryAt = new Date(Date.now() + BACKOFF_MS);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(run, BACKOFF_MS);
}

async function run() {
    if (looping || worker.state === "paused") return;
    looping = true;
    clearTimeout(retryTimer);
    worker.retryAt = null;
    try {
        for (;;) {
            if (worker.state === "paused") break;
            worker.state = "running";
            const { rows: [next] } = await pool.query(
                `SELECT youtube_id, title FROM videos
                 WHERE metadata_fetched_at IS NULL AND deleted_at IS NULL
                 ORDER BY added_at DESC LIMIT 1`);
            if (!next) {
                worker.state = "idle";
                break;
            }
            try {
                await processVideo(next, "background");
                worker.lastError = null;
            } catch (err) {
                if (!(err instanceof TransientError)) throw err;
                console.warn(`Metadata: ${err.message}; retrying in ${BACKOFF_MS / 60000} min.`);
                scheduleRetry(err.message);
                break;
            }
            await sleep(DELAY_MS);
        }
    } catch (err) {
        console.error("Metadata worker failed:", err);
        scheduleRetry(err.message);
    } finally {
        looping = false;
    }
}

// Start (or continue) filling in missing metadata. Safe to call any time;
// does nothing while paused or backing off.
function startMetadataWorker() {
    if (worker.state !== "waiting") run();
}

function pauseMetadataWorker() {
    clearTimeout(retryTimer);
    worker.retryAt = null;
    worker.state = "paused"; // the loop stops after the video in progress
}

// Resume after a pause, or skip the rest of a backoff.
function resumeMetadataWorker() {
    worker.state = "idle";
    run(); // if the loop is still finishing its pause, it just carries on
}

// Fetch one video's metadata right now (when its page is opened before the worker
// got to it, or "fetch again" on the Tasks page). Returns the saved values, or null
// if that didn't work within `timeoutMs`; the worker still picks it up later then.
async function fetchNow(id, timeoutMs = 4000, source = "page open") {
    const { rows: [video] } = await pool.query(
        `SELECT youtube_id, title FROM videos WHERE youtube_id = $1`, [id]);
    if (!video) return null;
    const work = processVideo(video, source);
    work.catch(() => {}); // a late failure after the timeout is fine
    const timeout = new Promise(resolve => setTimeout(resolve, timeoutMs, null));
    return Promise.race([work, timeout]).catch(() => null);
}

// Snapshot for the Tasks page and the Library notice.
async function metadataStatus({ detailed = false } = {}) {
    const { rows: [counts] } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE metadata_fetched_at IS NULL)::int AS pending,
                COUNT(*) FILTER (WHERE metadata_fetched_at IS NOT NULL AND channel_name IS NOT NULL)::int AS done,
                COUNT(*) FILTER (WHERE metadata_fetched_at IS NOT NULL AND channel_name IS NULL)::int AS no_data,
                COUNT(*)::int AS total
         FROM videos WHERE deleted_at IS NULL`);
    const status = {
        state: worker.state,
        running: worker.state === "running",
        pending: counts.pending,
        lastError: worker.lastError
    };
    if (!detailed) return status;

    const timed = worker.recent.filter(r => r.source === "background" && r.ms != null).slice(0, 20);
    const avgMs = timed.length ? timed.reduce((a, r) => a + r.ms, 0) / timed.length : 800;
    const [{ rows: upcoming }, { rows: noData }] = await Promise.all([
        pool.query(
            `SELECT youtube_id, title, added_at FROM videos
             WHERE metadata_fetched_at IS NULL AND deleted_at IS NULL
             ORDER BY added_at DESC LIMIT 20`),
        pool.query(
            `SELECT youtube_id, title, metadata_fetched_at FROM videos
             WHERE metadata_fetched_at IS NOT NULL AND channel_name IS NULL AND deleted_at IS NULL
             ORDER BY metadata_fetched_at DESC LIMIT 100`)
    ]);
    return {
        ...status,
        counts,
        current: worker.current,
        retryAt: worker.retryAt,
        startedAt: worker.startedAt,
        stats: worker.stats,
        delayMs: DELAY_MS,
        etaMs: counts.pending * (DELAY_MS + avgMs),
        recent: worker.recent,
        upcoming,
        noData
    };
}

module.exports = {
    fetchMetadata, fetchNow, extractHashtags, metadataStatus,
    startMetadataWorker, pauseMetadataWorker, resumeMetadataWorker
};

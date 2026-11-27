// Parses OneTab exports: one "url | title" per line.
// Non-YouTube links and blank lines are skipped.

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

function extractYoutubeId(rawUrl) {
    let url;
    try {
        url = new URL(rawUrl.trim());
    } catch {
        return null;
    }

    const host = url.hostname.replace(/^(www\.|m\.|music\.)/, "");
    let id = null;

    if (host === "youtu.be") {
        id = url.pathname.slice(1).split("/")[0];
    } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
        if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
            if (m) id = m[1];
        }
    }

    return id && ID_RE.test(id) ? id : null;
}

function cleanTitle(title) {
    return title
        .trim()
        .replace(/^\(\d+\)\s*/, "")      // "(3) " notification-count prefix
        .replace(/\s*-\s*YouTube$/, "")  // " - YouTube" suffix
        .trim();
}

function parseOneTab(text) {
    const videos = new Map(); // dedupe by id, first title wins
    const skipped = [];

    for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;

        const sep = line.indexOf(" | ");
        const url = sep === -1 ? line : line.slice(0, sep);
        const title = sep === -1 ? "" : line.slice(sep + 3);

        const id = extractYoutubeId(url);
        if (!id) {
            skipped.push(line.trim());
            continue;
        }
        if (!videos.has(id)) {
            videos.set(id, { youtube_id: id, title: cleanTitle(title) || id });
        }
    }

    return { videos: [...videos.values()], skipped };
}

module.exports = { parseOneTab, extractYoutubeId, cleanTitle };

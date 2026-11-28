// Sort page: one video at a time, file it into playlists with the keyboard.

const { queue, playlists } = JSON.parse(document.getElementById("sort-data").textContent);

const $ = id => document.getElementById(id);
const main = $("sort-main");
const player = $("sort-player");
const titleEl = $("sort-title");
const openLink = $("sort-open");
const list = $("sort-playlists");
const filter = $("sort-filter");
const filterHint = $("sort-filter-hint");
const statusEl = $("sort-status");
const progress = $("sort-progress");
const undoBtn = $("sort-undo");

let index = 0;
let yt = null;              // YT.Player, once the IFrame API has loaded
let ytReady = false;
let speed = 1;              // kept across videos, like YouTube
let membership = new Set(); // playlist ids the current video is in
let loadSeq = 0;
let active = 0;             // highlighted option while searching
const undoStack = [];       // { label, undo: async () => {} }

async function api(method, url, body) {
    const res = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
    return data;
}

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

function say(msg) {
    statusEl.textContent = msg;
}

function current() {
    return queue[index];
}

const videoUrl = v => `/api/videos/${encodeURIComponent(v.youtube_id)}`;
const memberUrl = (p, v) => `/api/playlists/${p.id}/videos/${encodeURIComponent(v.youtube_id)}`;

// ---- Search options ----
//
// While the search box has text, the options are the matching playlists plus,
// when no playlist has exactly that name, a "Create" option. One is highlighted
// (↑/↓ to move) and Enter picks it.

function options() {
    const q = filter.value.trim();
    if (!q) return playlists.map(p => ({ playlist: p }));

    const lower = q.toLowerCase();
    const matches = playlists
        .filter(p => p.name.toLowerCase().includes(lower))
        .sort((a, b) => {
            // exact match first, then prefix matches, then the rest
            const rank = p => (p.name.toLowerCase() === lower ? 0 : p.name.toLowerCase().startsWith(lower) ? 1 : 2);
            return rank(a) - rank(b) || a.name.localeCompare(b.name);
        })
        .map(p => ({ playlist: p }));
    const exact = matches.some(o => o.playlist.name.toLowerCase() === lower);
    return exact ? matches : [...matches, { create: q }];
}

function renderPlaylists() {
    const opts = options();
    const searching = filter.value.trim() !== "";
    active = Math.max(0, Math.min(active, opts.length - 1));
    list.replaceChildren();

    opts.forEach((o, i) => {
        let btn;
        if (o.create) {
            btn = el("button", { type: "button", className: "sort-pl sort-create" },
                el("span", { className: "sort-pl-name" }, `+ Create “${o.create}”`));
            btn.addEventListener("click", e => createAndSave(o.create, !e.shiftKey));
        } else {
            const p = o.playlist;
            btn = el("button", { type: "button", className: "sort-pl" }, el("span", { className: "sort-pl-name" }, p.name));
            if (p.exclude_from_recommendations) btn.append(el("span", { className: "badge" }, "hidden"));
            if (membership.has(p.id)) {
                btn.classList.add("in");
                btn.append(el("span", { className: "sort-check", ariaLabel: "saved" }, "✓"));
            }
            btn.title = "Click: save and next · Shift+click: add/remove without moving on";
            btn.addEventListener("click", e => {
                if (searching) closeSearch();
                return e.shiftKey ? toggle(p) : saveAndNext(p);
            });
        }
        if (searching && i === active) btn.classList.add("active");
        btn.addEventListener("mousedown", e => e.preventDefault()); // keep focus in the search box
        list.append(el("li", {}, btn));
    });

    if (!searching && playlists.length === 0) {
        list.append(el("li", { className: "meta" }, "No playlists yet. Press / and type a name to create one."));
    }

    filterHint.hidden = !searching;
    if (searching) {
        const o = opts[active];
        filterHint.textContent = o.create
            ? `Enter: create “${o.create}” and save`
            : `Enter: save to “${o.playlist.name}”`;
        filterHint.textContent += " · ↑↓ choose · Shift+Enter: stay on this video · Esc: cancel";
        list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
    }
}

function closeSearch() {
    filter.value = "";
    active = 0;
    filter.blur();
    renderPlaylists();
}

// ---- Video ----

function showVideo() {
    const seq = ++loadSeq;
    const video = current();
    $("sort-done").hidden = !!video;
    main.hidden = !video;
    progress.textContent = queue.length ? `${Math.min(index + 1, queue.length)} of ${queue.length}` : "";
    if (!video) {
        if (ytReady) yt.stopVideo(); // keep the player element; Undo may bring a video back
        return;
    }

    titleEl.textContent = video.title;
    $("sort-channel").textContent = video.channel_name || "";
    $("sort-channel").hidden = !video.channel_name;
    openLink.href = `/watch/${encodeURIComponent(video.youtube_id)}`;
    loadPlayer(video);
    $("sort-prev").disabled = index === 0;

    membership = new Set();
    renderPlaylists();
    api("GET", `${videoUrl(video)}/playlists`)
        .then(rows => {
            if (seq !== loadSeq) return;
            membership = new Set(rows.filter(r => r.has_video).map(r => r.id));
            renderPlaylists();
        })
        .catch(() => {});

    const next = queue[index + 1];
    if (next) new Image().src = `https://i.ytimg.com/vi/${next.youtube_id}/hqdefault.jpg`;
}

// ---- Player (YouTube IFrame API, so the hotkeys can control playback) ----

function loadPlayer(video) {
    if (ytReady) return yt.cueVideoById(video.youtube_id);
    if (yt || !window.YT?.Player) return; // created on API load / ready with the current video
    player.replaceChildren(el("div"));
    yt = new YT.Player(player.firstChild, {
        host: "https://www.youtube-nocookie.com",
        videoId: video.youtube_id,
        playerVars: { rel: 0, modestbranding: 1 },
        events: {
            onReady: () => {
                ytReady = true;
                const v = current();
                if (v && v.youtube_id !== video.youtube_id) yt.cueVideoById(v.youtube_id);
            },
            onStateChange: e => {
                // A newly cued video starts at 1×; apply the chosen speed once it plays.
                if (e.data === YT.PlayerState.PLAYING && yt.getPlaybackRate() !== speed) yt.setPlaybackRate(speed);
            }
        }
    });
}

window.onYouTubeIframeAPIReady = () => {
    const video = current();
    if (video) loadPlayer(video);
};

function togglePlay() {
    if (!ytReady) return;
    const state = yt.getPlayerState();
    if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) yt.pauseVideo();
    else yt.playVideo();
}

function seekBy(seconds) {
    if (!ytReady) return;
    const duration = yt.getDuration() || Infinity;
    yt.seekTo(Math.max(0, Math.min(yt.getCurrentTime() + seconds, duration)), true);
}

function changeSpeed(step) {
    if (!ytReady) return;
    const rates = yt.getAvailablePlaybackRates();
    if (!rates.length) return;
    let i = rates.indexOf(yt.getPlaybackRate());
    if (i === -1) i = rates.indexOf(1);
    speed = rates[Math.max(0, Math.min(i + step, rates.length - 1))];
    yt.setPlaybackRate(speed);
    say(`Speed ${speed}×`);
}

function go(to) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    index = Math.max(0, Math.min(to, queue.length));
    showVideo();
}

function pushUndo(label, undo) {
    undoStack.push({ label, undo });
    undoBtn.disabled = false;
}

function toggleFullscreen() {
    if (document.fullscreenElement) return document.exitFullscreen().catch(() => {});
    const frame = player.querySelector("iframe");
    if (frame) frame.requestFullscreen().catch(err => say("Fullscreen not available: " + err.message));
}

// ---- Actions ----

async function addTo(p, video) {
    await api("PUT", memberUrl(p, video));
    membership.add(p.id);
    const at = index;
    pushUndo(`Added to “${p.name}”`, async () => {
        await api("DELETE", memberUrl(p, video));
        go(at);
    });
}

async function saveAndNext(p) {
    const video = current();
    if (!video) return;
    try {
        if (!membership.has(p.id)) await addTo(p, video);
        say(`Saved “${video.title}” to ${p.name}.`);
        go(index + 1);
    } catch (err) {
        say("Could not save: " + err.message);
    }
}

async function toggle(p) {
    const video = current();
    if (!video) return;
    try {
        if (membership.has(p.id)) {
            await api("DELETE", memberUrl(p, video));
            membership.delete(p.id);
            const at = index;
            pushUndo(`Removed from “${p.name}”`, async () => {
                await api("PUT", memberUrl(p, video));
                go(at);
            });
            say(`Removed from ${p.name}.`);
        } else {
            await addTo(p, video);
            say(`Added to ${p.name}.`);
        }
        renderPlaylists();
    } catch (err) {
        say("Could not update playlist: " + err.message);
    }
}

async function createAndSave(name, advance) {
    const video = current();
    if (!video) return;
    try {
        const p = await api("POST", "/api/playlists", { name, youtube_id: video.youtube_id });
        if (!playlists.some(x => x.id === p.id)) {
            playlists.push({ ...p, exclude_from_recommendations: false });
            playlists.sort((a, b) => a.name.localeCompare(b.name));
        }
        membership.add(p.id);
        const at = index;
        pushUndo(`Added to “${p.name}”`, async () => {
            await api("DELETE", memberUrl(p, video));
            go(at);
        });
        closeSearch();
        say(`Created ${p.name} and saved “${video.title}” to it.`);
        if (advance) go(index + 1);
    } catch (err) {
        say("Could not create playlist: " + err.message);
    }
}

// Shuffle the videos after the current one (earlier ones keep their order, so Back
// and Undo still land where they should).
function shuffle() {
    const start = index + 1;
    if (queue.length - start < 2) return say("Nothing left to shuffle.");
    const before = queue.slice(start);
    const rest = before.slice();
    for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    queue.splice(start, rest.length, ...rest);
    pushUndo("Shuffle", async () => {
        queue.splice(start, queue.length - start, ...before);
        go(start - 1);
    });
    say(`Shuffled the ${rest.length} remaining videos.`);
    new Image().src = `https://i.ytimg.com/vi/${rest[0].youtube_id}/hqdefault.jpg`;
}

function skip() {
    if (current()) go(index + 1);
}

async function removeVideo() {
    const video = current();
    if (!video) return;
    try {
        await api("POST", `${videoUrl(video)}/remove`);
        const at = index;
        queue.splice(index, 1);
        pushUndo(`Removed “${video.title}”`, async () => {
            await api("POST", `${videoUrl(video)}/restore`);
            queue.splice(at, 0, video);
            go(at);
        });
        say(`Removed “${video.title}” (in Trash).`);
        go(index); // same index is now the next video
    } catch (err) {
        say("Could not remove: " + err.message);
    }
}

async function undo() {
    const item = undoStack.pop();
    undoBtn.disabled = undoStack.length === 0;
    if (!item) return;
    try {
        await item.undo();
        say(`Undid: ${item.label}.`);
    } catch (err) {
        undoStack.push(item);
        undoBtn.disabled = false;
        say("Could not undo: " + err.message);
    }
}

// ---- Wiring ----

$("sort-prev").addEventListener("click", () => go(index - 1));
$("sort-skip").addEventListener("click", skip);
$("sort-shuffle").addEventListener("click", shuffle);
$("sort-remove").addEventListener("click", removeVideo);
undoBtn.addEventListener("click", undo);

$("sort-new").addEventListener("submit", e => e.preventDefault());
filter.addEventListener("input", () => {
    active = 0;
    renderPlaylists();
});

filter.addEventListener("keydown", e => {
    const opts = options();
    switch (e.key) {
        case "Escape":
            e.preventDefault();
            return closeSearch();
        case "ArrowDown":
            e.preventDefault();
            active = (active + 1) % opts.length;
            return renderPlaylists();
        case "ArrowUp":
            e.preventDefault();
            active = (active - 1 + opts.length) % opts.length;
            return renderPlaylists();
        case "Enter": {
            e.preventDefault();
            if (!filter.value.trim()) return;
            const o = opts[active];
            const advance = !e.shiftKey;
            if (o.create) return createAndSave(o.create, advance);
            closeSearch();
            return advance ? saveAndNext(o.playlist) : toggle(o.playlist);
        }
    }
});

document.addEventListener("keydown", e => {
    if (e.target.closest("input, textarea, select") || e.altKey) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        return undo();
    }
    if (e.ctrlKey || e.metaKey) return;
    if (e.key === "/") { // may need Shift on some keyboard layouts
        e.preventDefault(); filter.focus(); filter.select(); return;
    }
    // Playback keys, as on YouTube's video page.
    switch (e.key) {
        case " ":
            e.preventDefault(); return togglePlay();
        case ">":
            e.preventDefault(); return changeSpeed(1);
        case "<":
            e.preventDefault(); return changeSpeed(-1);
    }
    if (e.shiftKey) return;

    switch (e.key.toLowerCase()) {
        case "arrowleft":
            e.preventDefault(); return seekBy(-5);
        case "arrowright":
            e.preventDefault(); return seekBy(5);
        case "s":
            e.preventDefault(); return skip();
        case "r":
            e.preventDefault(); return shuffle();
        case "a":
            e.preventDefault(); return go(index - 1);
        case "n":
            e.preventDefault(); filter.focus(); filter.select(); return;
        case "f":
            e.preventDefault(); return toggleFullscreen();
        case "x": case "delete":
            e.preventDefault(); return removeVideo();
        case "z":
            e.preventDefault(); return undo();
    }
});

// Clicking the embedded player moves keyboard focus into YouTube's iframe, where our
// hotkeys can't see key presses. Take focus back right after the click lands, so
// the player's mouse controls still work and the hotkeys keep working too.
window.addEventListener("blur", () => {
    setTimeout(() => {
        if (document.activeElement?.tagName === "IFRAME") {
            document.activeElement.blur();
            window.focus();
        }
    }, 0);
});

// Don't leave clicked buttons focused: Space (play/pause) would also "press" them again.
main.addEventListener("click", e => e.target.closest("button")?.blur());

if (queue.length === 0) {
    $("sort-empty").hidden = false;
} else {
    showVideo();
}

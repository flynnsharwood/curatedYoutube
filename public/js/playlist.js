const grid = document.querySelector(".grid");
const pid = grid.dataset.pid;
let emptyMsg = document.querySelector(".empty");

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

function cardFor(id) {
    return grid.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
}

function makeCard(video) {
    const card = el("div", { className: "card" },
        el("a", { href: `/watch/${encodeURIComponent(video.youtube_id)}` },
            el("img", { src: `https://i.ytimg.com/vi/${encodeURIComponent(video.youtube_id)}/mqdefault.jpg`, alt: "" }),
            el("span", { className: "title" }, video.title)
        ),
        ...(video.channel_name ? [el("span", { className: "meta card-meta" },
            el("a", { className: "channel", href: `/?channel=${encodeURIComponent(video.channel_name)}` }, video.channel_name))] : []),
        el("button", {
            type: "button",
            className: "remove",
            title: "Remove from this playlist",
            ariaLabel: `Remove ${video.title} from playlist`
        }, "✕")
    );
    card.dataset.id = video.youtube_id;
    return card;
}

// ---- Remove from playlist (✕ on a card) ----

grid.addEventListener("click", async e => {
    const btn = e.target.closest(".remove");
    if (!btn) return;
    const card = btn.closest(".card");
    try {
        await api("DELETE", `/api/playlists/${pid}/videos/${encodeURIComponent(card.dataset.id)}`);
        card.remove();
        resetResult(card.dataset.id);
    } catch (err) {
        alert("Could not remove from playlist: " + err.message);
    }
});

// Right-click menu: unticking this playlist removes the card here.
grid.addEventListener("playlist-membership", e => {
    const { playlistId, youtubeId, added } = e.detail;
    if (playlistId === Number(pid) && !added) {
        cardFor(youtubeId)?.remove();
        resetResult(youtubeId);
    }
});

// If a video added from search is removed some other way, make its search row addable again.
function resetResult(id) {
    const li = document.querySelector(`#lib-results li[data-id="${CSS.escape(id)}"]`);
    if (li) setRowAdded(li, false);
    if (lastBatch) {
        const remaining = lastBatch.filter(v => v.youtube_id !== id);
        showStatus(remaining.length ? remaining : null);
    }
    updateToolbar();
}

// ---- Play on YouTube ----
//
// youtube.com/watch_videos?video_ids=a,b,c turns a list of ids into a temporary
// (unsaved) playlist. YouTube caps it at 50 videos, so longer playlists are split
// into parts: part 1 opens right away and links to every part are shown.

const YT_MAX = 50;
const openYoutube = document.getElementById("open-youtube");
const ytParts = document.getElementById("yt-parts");

function youtubeLinks() {
    const ids = [...grid.querySelectorAll(".card[data-id]")].map(c => encodeURIComponent(c.dataset.id));
    const links = [];
    for (let i = 0; i < ids.length; i += YT_MAX) {
        const chunk = ids.slice(i, i + YT_MAX);
        links.push({
            url: `https://www.youtube.com/watch_videos?video_ids=${chunk.join(",")}`,
            from: i + 1,
            to: i + chunk.length
        });
    }
    return links;
}

openYoutube.addEventListener("click", () => {
    const links = youtubeLinks();
    if (!links.length) return;
    window.open(links[0].url, "_blank", "noopener");
    if (links.length === 1) {
        ytParts.hidden = true;
        return;
    }
    ytParts.replaceChildren(`YouTube allows ${YT_MAX} videos per list, so this one is split:`);
    links.forEach((l, i) => {
        ytParts.append(" ", el("a", { href: l.url, target: "_blank", rel: "noopener" },
            `Part ${i + 1} (${l.from}–${l.to})`));
    });
    ytParts.hidden = false;
});

// Keep the button in step with cards added or removed on this page.
new MutationObserver(() => {
    openYoutube.disabled = !grid.querySelector(".card[data-id]");
    ytParts.hidden = true; // part links would be stale
}).observe(grid, { childList: true });

// ---- Add from library ----
//
// Results exclude videos already in the playlist. Adding (one or many) keeps the rows
// in place marked "Added" with an Undo, and a status line offers to undo the whole batch.

const search = document.getElementById("lib-search");
const results = document.getElementById("lib-results");
const toolbar = document.getElementById("lib-toolbar");
const selectAll = document.getElementById("lib-select-all");
const addSelected = document.getElementById("lib-add-selected");
const status = document.getElementById("lib-status");
const statusText = status.querySelector("span");
const statusUndo = status.querySelector("button");

let searchTimer, searchSeq = 0;
let lastBatch = null; // [{ youtube_id, title }] from the most recent add

function rows() {
    return [...results.querySelectorAll("li[data-id]")];
}
function pendingRows() {
    return rows().filter(li => !li.classList.contains("added"));
}

function updateToolbar() {
    const pending = pendingRows();
    const checked = pending.filter(li => li.querySelector(".pick").checked);
    toolbar.hidden = rows().length === 0;
    selectAll.disabled = pending.length === 0;
    selectAll.checked = pending.length > 0 && checked.length === pending.length;
    selectAll.indeterminate = checked.length > 0 && checked.length < pending.length;
    addSelected.disabled = checked.length === 0;
    addSelected.textContent = checked.length ? `Add selected (${checked.length})` : "Add selected";
}

function setRowAdded(li, added) {
    li.classList.toggle("added", added);
    const pick = li.querySelector(".pick");
    pick.checked = false;
    pick.disabled = added;
    li.querySelector(".add").hidden = added;
    li.querySelector(".undo-one").hidden = !added;
}

function showStatus(batch) {
    lastBatch = batch;
    if (!batch?.length) {
        status.hidden = true;
        return;
    }
    statusText.textContent = batch.length === 1
        ? `Added “${batch[0].title}”.`
        : `Added ${batch.length} videos.`;
    statusUndo.textContent = batch.length === 1 ? "Undo" : "Undo all";
    status.hidden = false;
}

function renderResults(data, q) {
    results.replaceChildren();
    if (!q) return updateToolbar();

    if (data.videos.length === 0) {
        results.append(el("li", { className: "meta" }, "No matches that aren't already in this playlist."));
        return updateToolbar();
    }

    for (const v of data.videos) {
        const pick = el("input", { type: "checkbox", className: "pick", ariaLabel: `Select ${v.title}` });
        const li = el("li", {},
            pick,
            el("img", { src: `https://i.ytimg.com/vi/${encodeURIComponent(v.youtube_id)}/default.jpg`, alt: "", loading: "lazy" }),
            el("span", { className: "result-text" },
                el("span", { className: "result-title", title: v.title }, v.title),
                ...(v.channel_name ? [el("span", { className: "result-channel" }, v.channel_name)] : [])),
            el("button", { type: "button", className: "add" }, "Add"),
            el("button", { type: "button", className: "undo-one link-button", hidden: true }, "Added · Undo")
        );
        li.dataset.id = v.youtube_id;
        li.video = v;
        results.append(li);
    }
    if (data.more) {
        results.append(el("li", { className: "meta" }, `Showing the first ${data.videos.length}. Refine the search to see more.`));
    }
    updateToolbar();
}

async function add(videos) {
    if (!videos.length) return;
    try {
        await api("POST", `/api/playlists/${pid}/videos/add`, { ids: videos.map(v => v.youtube_id) });
    } catch (err) {
        return alert("Could not add to playlist: " + err.message);
    }
    for (const v of videos) {
        if (!cardFor(v.youtube_id)) grid.append(makeCard(v));
        const li = results.querySelector(`li[data-id="${CSS.escape(v.youtube_id)}"]`);
        if (li) setRowAdded(li, true);
    }
    emptyMsg?.remove();
    emptyMsg = null;
    showStatus(videos);
    updateToolbar();
}

async function undo(videos) {
    if (!videos.length) return;
    try {
        await api("POST", `/api/playlists/${pid}/videos/remove`, { ids: videos.map(v => v.youtube_id) });
    } catch (err) {
        return alert("Could not undo: " + err.message);
    }
    const ids = new Set(videos.map(v => v.youtube_id));
    for (const id of ids) {
        cardFor(id)?.remove();
        const li = results.querySelector(`li[data-id="${CSS.escape(id)}"]`);
        if (li) setRowAdded(li, false);
    }
    const remaining = (lastBatch || []).filter(v => !ids.has(v.youtube_id));
    showStatus(remaining.length ? remaining : null);
    updateToolbar();
}

results.addEventListener("click", e => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    if (e.target.closest(".add")) add([li.video]);
    else if (e.target.closest(".undo-one")) undo([li.video]);
});
results.addEventListener("change", e => {
    if (e.target.classList.contains("pick")) updateToolbar();
});

selectAll.addEventListener("change", () => {
    for (const li of pendingRows()) li.querySelector(".pick").checked = selectAll.checked;
    updateToolbar();
});

addSelected.addEventListener("click", () => {
    add(pendingRows().filter(li => li.querySelector(".pick").checked).map(li => li.video));
});

statusUndo.addEventListener("click", () => undo(lastBatch || []));

search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
        const q = search.value.trim();
        const seq = ++searchSeq;
        if (!q) return renderResults({ videos: [] }, q);
        let data = { videos: [] };
        try {
            data = await api("GET", `/api/videos/search?playlist=${pid}&q=${encodeURIComponent(q)}`);
        } catch { /* show no results */ }
        if (seq === searchSeq) renderResults(data, q); // ignore out-of-order responses
    }, 200);
});

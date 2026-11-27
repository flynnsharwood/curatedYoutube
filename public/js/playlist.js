const grid = document.querySelector(".grid");
const pid = grid.dataset.pid;
const emptyMsg = document.querySelector(".empty");

function thumb(id) {
    return `https://i.ytimg.com/vi/${encodeURIComponent(id)}/mqdefault.jpg`;
}

function makeCard(video) {
    const card = document.createElement("div");
    card.className = "card";
    card.dataset.id = video.youtube_id;

    const link = document.createElement("a");
    link.href = `/watch/${encodeURIComponent(video.youtube_id)}`;
    const img = document.createElement("img");
    img.src = thumb(video.youtube_id);
    img.alt = "";
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = video.title;
    link.append(img, title);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.title = "Remove from this playlist";
    remove.setAttribute("aria-label", `Remove ${video.title} from playlist`);
    remove.textContent = "✕";

    card.append(link, remove);
    return card;
}

// ---- Remove from playlist ----

grid.addEventListener("click", async e => {
    const btn = e.target.closest(".remove");
    if (!btn) return;
    const card = btn.closest(".card");
    const res = await fetch(`/api/playlists/${pid}/videos/${encodeURIComponent(card.dataset.id)}`, { method: "DELETE" });
    if (!res.ok) return alert("Could not remove from playlist.");
    card.remove();
    markResult(card.dataset.id, false);
});

// ---- Add from library ----

const search = document.getElementById("lib-search");
const results = document.getElementById("lib-results");
let searchTimer, searchSeq = 0;

function markResult(id, inPlaylist) {
    const li = results.querySelector(`li[data-id="${CSS.escape(id)}"]`);
    if (!li) return;
    const btn = li.querySelector("button");
    btn.disabled = inPlaylist;
    btn.textContent = inPlaylist ? "Added" : "Add";
}

function renderResults(videos, q) {
    results.replaceChildren();
    if (!q) return;
    if (videos.length === 0) {
        const li = document.createElement("li");
        li.className = "meta";
        li.textContent = "No matches in your library.";
        results.append(li);
        return;
    }
    for (const v of videos) {
        const li = document.createElement("li");
        li.dataset.id = v.youtube_id;
        const img = document.createElement("img");
        img.src = `https://i.ytimg.com/vi/${encodeURIComponent(v.youtube_id)}/default.jpg`;
        img.alt = "";
        img.loading = "lazy";
        const title = document.createElement("span");
        title.textContent = v.title;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.addEventListener("click", () => addFromLibrary(v));
        li.append(img, title, btn);
        results.append(li);
        markResult(v.youtube_id, v.in_playlist);
    }
}

async function addFromLibrary(video) {
    const res = await fetch(`/api/playlists/${pid}/videos/${encodeURIComponent(video.youtube_id)}`, { method: "PUT" });
    if (!res.ok) return alert("Could not add to playlist.");
    if (!grid.querySelector(`.card[data-id="${CSS.escape(video.youtube_id)}"]`)) {
        grid.append(makeCard(video));
    }
    emptyMsg?.remove();
    markResult(video.youtube_id, true);
}

search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
        const q = search.value.trim();
        const seq = ++searchSeq;
        if (!q) return renderResults([], q);
        const res = await fetch(`/api/videos/search?playlist=${pid}&q=${encodeURIComponent(q)}`);
        const videos = res.ok ? await res.json() : [];
        if (seq === searchSeq) renderResults(videos, q); // ignore out-of-order responses
    }, 200);
});

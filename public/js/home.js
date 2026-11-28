// Remove a video from the homepage (soft delete). The card stays in place with an
// Undo button over its thumbnail until the page is reloaded.
// Removed videos go to Trash in the Library, where they can also be restored later.

const grid = document.querySelector(".grid");
const undoStack = []; // ids, most recent last (for Ctrl/Cmd+Z)

async function post(url) {
    const res = await fetch(url, { method: "POST" });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
}

function setRemoved(card, removed) {
    card.classList.toggle("removed", removed);
    card.querySelector(".removed-overlay").hidden = !removed;
    card.querySelector(".remove").hidden = removed;
    const link = card.querySelector("a");
    if (removed) link.setAttribute("tabindex", "-1");
    else link.removeAttribute("tabindex");
}

async function remove(card) {
    const id = card.dataset.id;
    setRemoved(card, true);
    try {
        await post(`/api/videos/${encodeURIComponent(id)}/remove`);
        undoStack.push(id);
        card.querySelector(".undo").focus();
    } catch (err) {
        setRemoved(card, false);
        alert("Could not remove video: " + err.message);
    }
}

async function undo(card) {
    const id = card.dataset.id;
    setRemoved(card, false);
    try {
        await post(`/api/videos/${encodeURIComponent(id)}/restore`);
        const i = undoStack.lastIndexOf(id);
        if (i !== -1) undoStack.splice(i, 1);
    } catch (err) {
        setRemoved(card, true);
        alert("Could not restore video: " + err.message);
    }
}

grid?.addEventListener("click", e => {
    const card = e.target.closest(".card");
    if (!card) return;
    if (e.target.closest(".remove")) remove(card);
    else if (e.target.closest(".undo")) undo(card);
});

// "/" jumps to the search box.
const searchBox = document.getElementById("explore-search");
document.addEventListener("keydown", e => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.target.closest("input, textarea, select")) return;
    e.preventDefault();
    searchBox.focus();
    searchBox.select();
});

// Ctrl/Cmd+Z undoes the most recent removal.
document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key === "z" && undoStack.length) {
        e.preventDefault();
        const id = undoStack[undoStack.length - 1];
        const card = grid.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
        if (card) undo(card);
    }
});

// ---- Playlist hashtags on thumbnails ----

// Tags sit inside the card's link, so handle clicks ourselves to open the playlist instead.
grid?.addEventListener("click", e => {
    const tag = e.target.closest(".tag[data-pid]");
    if (!tag) return;
    e.preventDefault();
    e.stopPropagation();
    window.location.href = `/playlists/${tag.dataset.pid}`;
}, true);

// Keep tags in sync when playlists change from the right-click menu.
grid?.addEventListener("playlist-membership", e => {
    const { playlistId, added, name } = e.detail;
    const bar = e.target.closest(".card")?.querySelector(".tag-bar");
    if (!bar) return;
    const existing = bar.querySelector(`.tag[data-pid="${playlistId}"]`);
    if (added && !existing) {
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.dataset.pid = playlistId;
        tag.title = "Open playlist";
        tag.textContent = `#${name}`;
        const after = [...bar.children].find(t => t.textContent.slice(1).localeCompare(name) > 0);
        bar.insertBefore(tag, after || null);
    } else if (!added && existing) {
        existing.remove();
    }
    bar.hidden = bar.children.length === 0;
});

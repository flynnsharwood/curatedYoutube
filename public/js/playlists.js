// Playlists page: hover button to hide/unhide a playlist from recommendations, and
// "Hide all" / "Unhide all" with an Undo that restores exactly the playlists they changed.

const grid = document.getElementById("playlist-grid");
const hideAll = document.getElementById("hide-all");
const unhideAll = document.getElementById("unhide-all");
const hiddenCount = document.getElementById("hidden-count");
const shownCount = document.getElementById("shown-count");
const bulkStatus = document.getElementById("bulk-status");
const bulkText = bulkStatus.querySelector("span");
const bulkUndo = bulkStatus.querySelector("button");
let lastBulk = null; // { ids, hidden } from the most recent bulk action

async function post(url, body) {
    const res = await fetch(url, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
    return data;
}

function setHidden(card, hidden) {
    card.classList.toggle("is-hidden", hidden);
    const btn = card.querySelector(".hide-toggle");
    btn.textContent = hidden ? "Unhide" : "Hide";
    btn.title = hidden ? "Show in recommendations again" : "Hide from recommendations";
}

function updateCount() {
    const total = grid.querySelectorAll(".playlist-card").length;
    const n = grid.querySelectorAll(".playlist-card.is-hidden").length;
    hiddenCount.textContent = n;
    shownCount.textContent = total - n;
    unhideAll.hidden = n === 0;
    hideAll.hidden = total - n === 0;
}

function applyHidden(ids, hidden) {
    for (const id of ids) {
        const card = grid.querySelector(`.playlist-card[data-pid="${id}"]`);
        if (card) setHidden(card, hidden);
    }
    updateCount();
}

function showBulkStatus(bulk) {
    lastBulk = bulk;
    if (!bulk?.ids.length) {
        bulkStatus.hidden = true;
        return;
    }
    const n = bulk.ids.length;
    bulkText.textContent = `${bulk.hidden ? "Hid" : "Unhid"} ${n} playlist${n === 1 ? "" : "s"}.`;
    bulkStatus.hidden = false;
}

async function bulk(button, url, hidden) {
    button.disabled = true;
    try {
        const { ids } = await post(url);
        applyHidden(ids, hidden);
        showBulkStatus({ ids, hidden });
    } catch (err) {
        alert(`Could not ${hidden ? "hide" : "unhide"} playlists: ` + err.message);
    } finally {
        button.disabled = false;
        button.blur();
    }
}

grid.addEventListener("click", async e => {
    const btn = e.target.closest(".hide-toggle");
    if (!btn) return;
    const card = btn.closest(".playlist-card");
    const hide = !card.classList.contains("is-hidden");
    btn.disabled = true;
    try {
        const { exclude } = await post(`/api/playlists/${card.dataset.pid}/exclude`, { exclude: hide });
        setHidden(card, exclude);
        updateCount();
        showBulkStatus(null); // a bulk undo would now also revert this change
    } catch (err) {
        alert("Could not update playlist: " + err.message);
    } finally {
        btn.disabled = false;
        btn.blur();
    }
});

hideAll.addEventListener("click", () => bulk(hideAll, "/api/playlists/hide-all", true));
unhideAll.addEventListener("click", () => bulk(unhideAll, "/api/playlists/unhide-all", false));

bulkUndo.addEventListener("click", async () => {
    if (!lastBulk) return;
    const { ids, hidden } = lastBulk;
    bulkUndo.disabled = true;
    try {
        const { ids: changed } = await post("/api/playlists/set-hidden", { ids, exclude: !hidden });
        applyHidden(changed, !hidden);
        showBulkStatus(null);
    } catch (err) {
        alert("Could not undo: " + err.message);
    } finally {
        bulkUndo.disabled = false;
    }
});

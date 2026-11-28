// Playlists page: hover button to hide/unhide a playlist from recommendations, and "Unhide all".

const grid = document.getElementById("playlist-grid");
const unhideAll = document.getElementById("unhide-all");
const hiddenCount = document.getElementById("hidden-count");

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
    const n = grid.querySelectorAll(".playlist-card.is-hidden").length;
    hiddenCount.textContent = n;
    unhideAll.hidden = n === 0;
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
    } catch (err) {
        alert("Could not update playlist: " + err.message);
    } finally {
        btn.disabled = false;
        btn.blur();
    }
});

unhideAll.addEventListener("click", async () => {
    unhideAll.disabled = true;
    try {
        const { ids } = await post("/api/playlists/unhide-all");
        for (const id of ids) {
            const card = grid.querySelector(`.playlist-card[data-pid="${id}"]`);
            if (card) setHidden(card, false);
        }
        updateCount();
    } catch (err) {
        alert("Could not unhide playlists: " + err.message);
    } finally {
        unhideAll.disabled = false;
    }
});

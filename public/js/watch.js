// Video page controls. Everything goes through fetch so the player keeps playing.

const id = document.body.dataset.id;
const weightInput = document.getElementById("weight");
const status = document.getElementById("weight-status");
const defaultStatus = status.textContent;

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

let statusTimer;
function flash(msg) {
    status.textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => (status.textContent = defaultStatus), 2500);
}

// ---- Multiplier ----

async function setWeight(body) {
    try {
        const { weight } = await api("POST", `/api/videos/${id}/weight`, body);
        weightInput.value = weight;
        flash(`Multiplier saved: ${weight}`);
    } catch (err) {
        flash("Could not save: " + err.message);
    }
}

document.getElementById("vote-up").addEventListener("click", () => setWeight({ vote: "up" }));
document.getElementById("vote-down").addEventListener("click", () => setWeight({ vote: "down" }));
weightInput.addEventListener("change", () => {
    if (weightInput.value === "") return;
    setWeight({ weight: Number(weightInput.value) });
});

// ---- Playlists ----

const list = document.getElementById("playlists");

list.addEventListener("change", async e => {
    const box = e.target;
    if (!box.dataset.pid) return;
    const url = `/api/playlists/${box.dataset.pid}/videos/${id}`;
    try {
        await api(box.checked ? "PUT" : "DELETE", url);
    } catch (err) {
        box.checked = !box.checked;
        alert("Could not update playlist: " + err.message);
    }
});

document.getElementById("new-playlist").addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target;
    const name = form.elements.name.value.trim();
    if (!name) return;
    try {
        const p = await api("POST", "/api/playlists", { name, youtube_id: id });
        let box = list.querySelector(`input[data-pid="${p.id}"]`);
        if (!box) {
            const li = document.createElement("li");
            const label = document.createElement("label");
            box = document.createElement("input");
            box.type = "checkbox";
            box.dataset.pid = p.id;
            label.append(box, " ", p.name);
            li.append(label);
            list.append(li);
        }
        box.checked = true;
        form.reset();
    } catch (err) {
        alert("Could not create playlist: " + err.message);
    }
});

// ---- Remove from library (soft delete → Trash), with undo ----

const removeBtn = document.getElementById("remove-video");
const removedNotice = document.getElementById("removed-notice");
const restoreBtn = document.getElementById("restore-video");

function showRemoved(removed) {
    removeBtn.hidden = removed;
    removedNotice.hidden = !removed;
}

removeBtn.addEventListener("click", async () => {
    try {
        await api("POST", `/api/videos/${id}/remove`);
        showRemoved(true);
        restoreBtn.focus();
    } catch (err) {
        alert("Could not remove video: " + err.message);
    }
});

restoreBtn.addEventListener("click", async () => {
    try {
        await api("POST", `/api/videos/${id}/restore`);
        showRemoved(false);
    } catch (err) {
        alert("Could not restore video: " + err.message);
    }
});

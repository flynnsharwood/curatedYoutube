// Tasks page: live status of the background metadata fetch. Polls /api/tasks while
// the tab is visible and redraws from each snapshot.

const POLL_MS = 2000;
const $ = id => document.getElementById(id);

let status = JSON.parse($("tasks-data").textContent);
let pollTimer = null;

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
    node.append(...children.filter(c => c != null));
    return node;
}

// ---- Formatting ----

const thumb = id => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/default.jpg`;
const watchUrl = id => `/watch/${encodeURIComponent(id)}`;

function duration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function clock(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function ago(iso) {
    return duration(Date.now() - new Date(iso).getTime()) + " ago";
}

const STATES = {
    running: ["Running", "ok"],
    idle: ["Idle", "muted"],
    waiting: ["Waiting to retry", "warn"],
    paused: ["Paused", "muted"]
};

const SOURCES = { background: "background", "page open": "opened video", manual: "fetch again" };

function videoCell(v) {
    return el("td", {},
        el("a", { href: watchUrl(v.youtube_id), className: "task-video" },
            el("img", { src: thumb(v.youtube_id), alt: "", loading: "lazy" }),
            el("span", {}, v.title)));
}

function resultCell(r) {
    if (r.result === "found") {
        return el("td", {},
            el("span", { className: "badge ok" }, "found"), " ",
            el("a", { href: `/?channel=${encodeURIComponent(r.channel_name)}` }, r.channel_name),
            r.hashtags?.length ? el("span", { className: "meta" }, " " + r.hashtags.map(t => "#" + t).join(" ")) : null);
    }
    if (r.result === "no_data") {
        return el("td", {}, el("span", { className: "badge" }, "no data"),
            el("span", { className: "meta" }, " unavailable on YouTube"));
    }
    return el("td", {}, el("span", { className: "badge warn" }, "will retry"),
        el("span", { className: "meta" }, " " + (r.error || "")));
}

// ---- Render ----

function render() {
    const s = status;
    const [label, tone] = STATES[s.state] || [s.state, "muted"];
    const pill = $("task-state");
    pill.textContent = label;
    pill.className = `state-pill ${tone}`;

    $("task-pause").hidden = !(s.state === "running" || s.state === "waiting" || (s.state === "idle" && s.pending));
    $("task-resume").hidden = !(s.state === "paused" || s.state === "waiting");
    $("task-resume").textContent = s.state === "waiting" ? "Retry now" : "Resume";
    $("task-delay").textContent = (s.delayMs / 1000).toString();

    // Progress
    const c = s.counts;
    const pct = n => (c.total ? (100 * n) / c.total : 0);
    $("progress-done").style.width = pct(c.done) + "%";
    $("progress-nodata").style.width = pct(c.no_data) + "%";
    const processed = c.done + c.no_data;
    let text = `${processed} of ${c.total} videos processed (${c.done} with channel info, ${c.no_data} with no data). `;
    if (c.pending) {
        text += `${c.pending} to go`;
        if (s.state === "running") text += `, about ${duration(s.etaMs)} left`;
        text += ".";
    } else {
        text += "All done.";
    }
    $("task-progress-text").textContent = text;

    // Backoff / problems
    const problem = $("task-problem");
    if (s.state === "waiting") {
        problem.textContent = `YouTube refused or couldn't be reached (${s.lastError}). ` +
            `Trying again ${s.retryAt ? `at ${clock(s.retryAt)}` : "soon"}; “Retry now” skips the wait.`;
        problem.hidden = false;
    } else if (s.state === "paused" && s.lastError) {
        problem.textContent = `Last problem: ${s.lastError}`;
        problem.hidden = false;
    } else {
        problem.hidden = true;
    }

    // Current video
    const cur = $("task-current");
    if (s.current) {
        cur.querySelector("img").src = thumb(s.current.youtube_id);
        const link = cur.querySelector(".current-title");
        link.href = watchUrl(s.current.youtube_id);
        link.textContent = s.current.title;
        cur.querySelector(".current-detail").textContent =
            `${SOURCES[s.current.source] || s.current.source} · started ${ago(s.current.started_at)}`;
        cur.hidden = false;
    } else {
        cur.hidden = true;
    }

    // Recent activity
    $("started-at").textContent = new Date(s.startedAt).toLocaleString();
    $("task-stats").textContent =
        `${s.stats.found} found, ${s.stats.noData} with no data, ${s.stats.retries} failed attempts.`;
    $("recent").replaceChildren(...s.recent.map(r => el("tr", {},
        el("td", { className: "meta nowrap", title: new Date(r.at).toLocaleString() }, clock(r.at)),
        el("td", { className: "meta nowrap" }, SOURCES[r.source] || r.source),
        videoCell(r),
        resultCell(r))));
    $("recent-empty").hidden = s.recent.length > 0;

    // Up next
    $("upcoming").replaceChildren(...s.upcoming.map((v, i) => el("tr", {},
        el("td", { className: "meta nowrap" }, `${i + 1}.`),
        videoCell(v))));
    $("upcoming-empty").hidden = s.upcoming.length > 0;
    const more = c.pending - s.upcoming.length;
    $("upcoming-more").hidden = more <= 0;
    $("upcoming-more").textContent = `…and ${more} more.`;

    // No data
    $("nodata-count").textContent = c.no_data;
    $("nodata").replaceChildren(...s.noData.map(v => {
        const btn = el("button", { type: "button", className: "fetch-again" }, "Fetch again");
        btn.dataset.id = v.youtube_id;
        return el("tr", {},
            videoCell(v),
            el("td", { className: "meta nowrap" }, `checked ${ago(v.metadata_fetched_at)}`),
            el("td", { className: "nowrap" }, btn));
    }));
    if (c.no_data > s.noData.length) {
        $("nodata").append(el("tr", {}, el("td", { className: "meta", colSpan: 3 },
            `Showing the latest ${s.noData.length}.`)));
    }
}

// ---- Polling and actions ----

async function refresh() {
    try {
        status = (await api("GET", "/api/tasks")).metadata;
        render();
    } catch {
        $("task-problem").textContent = "Can't reach the server.";
        $("task-problem").hidden = false;
    }
}

function schedule() {
    clearTimeout(pollTimer);
    if (!document.hidden) pollTimer = setTimeout(async () => { await refresh(); schedule(); }, POLL_MS);
}

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
    schedule();
});

async function control(action) {
    try {
        status = (await api("POST", `/api/tasks/metadata/${action}`)).metadata;
        render();
    } catch (err) {
        alert(`Could not ${action}: ${err.message}`);
    }
}

$("task-pause").addEventListener("click", () => control("pause"));
$("task-resume").addEventListener("click", () => control("resume"));

$("nodata").addEventListener("click", async e => {
    const btn = e.target.closest(".fetch-again");
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = "Fetching…";
    try {
        const r = await api("POST", `/api/tasks/metadata/${encodeURIComponent(btn.dataset.id)}/fetch`);
        btn.replaceWith(el("span", { className: "meta" }, r.channel_name ? `Found: ${r.channel_name}` : "Still no data"));
        setTimeout(refresh, 1500);
    } catch (err) {
        btn.disabled = false;
        btn.textContent = "Fetch again";
        alert(err.message);
    }
});

render();
schedule();

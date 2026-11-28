// ==UserScript==
// @name         Curated YouTube: add button
// @namespace    curated-youtube
// @version      1.0.1
// @description  Adds a button to YouTube video pages that saves the video to your Curated YouTube library.
// @match        https://www.youtube.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @connect      localhost
// @connect      127.0.0.1
// @connect      *
// @downloadURL  http://localhost:3000/curated-youtube.user.js
// @updateURL    http://localhost:3000/curated-youtube.user.js
// ==/UserScript==

(function () {
    "use strict";

    // ---- Settings ----

    const server = () => GM_getValue("server", "http://localhost:3000").replace(/\/+$/, "");

    GM_registerMenuCommand("Set Curated YouTube server URL…", () => {
        const url = prompt("Curated YouTube server URL", server());
        if (url) {
            GM_setValue("server", url.trim());
            refresh();
        }
    });

    // ---- Server API ----
    //
    // GM_xmlhttpRequest runs outside the page, so it isn't subject to CORS or to
    // youtube.com's content security policy; the server needs no CORS headers.

    function api(method, path, body) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method,
                url: server() + path,
                headers: body ? { "Content-Type": "application/json" } : {},
                data: body ? JSON.stringify(body) : undefined,
                timeout: 8000,
                onload: r => {
                    let data = {};
                    try { data = JSON.parse(r.responseText); } catch { /* not JSON */ }
                    if (r.status >= 200 && r.status < 300) resolve(data);
                    else reject(Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status, data }));
                },
                onerror: () => reject(Object.assign(new Error(`Can't reach ${server()}`), { status: 0 })),
                ontimeout: () => reject(Object.assign(new Error(`${server()} timed out`), { status: 0 }))
            });
        });
    }

    // ---- Page helpers ----

    function currentVideoId() {
        const url = new URL(location.href);
        if (url.pathname === "/watch") return url.searchParams.get("v");
        const m = url.pathname.match(/^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})/);
        return m ? m[1] : null;
    }

    function currentTitle() {
        const h1 = document.querySelector("ytd-watch-metadata h1");
        const text = h1?.textContent.trim();
        return text || document.title; // server strips "(3) " and " - YouTube"
    }

    // Where the button goes on a normal watch page: next to the channel / Subscribe row.
    // YouTube changes its markup from time to time; if none of these exist, the button
    // floats in the bottom-left corner instead (also used for Shorts).
    const ANCHORS = ["ytd-watch-metadata #owner", "#above-the-fold #owner", "ytd-watch-metadata #actions"];

    function findAnchor() {
        for (const sel of ANCHORS) {
            const node = document.querySelector(sel);
            if (node && node.offsetParent !== null) return node;
        }
        return null;
    }

    // ---- Button ----
    //
    // Built with createElement/textContent only: youtube.com enforces Trusted Types,
    // so assigning innerHTML would throw.

    const style = document.createElement("style");
    style.textContent = `
        .cyt-btn {
            display: inline-flex; align-items: center; gap: 6px;
            height: 36px; padding: 0 16px; margin-left: 8px;
            border: 0; border-radius: 18px; cursor: pointer; white-space: nowrap;
            font: 500 14px/36px Roboto, Arial, sans-serif;
            color: var(--yt-spec-text-primary, #f1f1f1);
            background: var(--yt-spec-badge-chip-background, rgba(255, 255, 255, 0.1));
        }
        .cyt-btn:hover { background: var(--yt-spec-button-chip-background-hover, rgba(255, 255, 255, 0.2)); }
        .cyt-btn[disabled] { opacity: 0.6; cursor: default; }
        .cyt-btn.cyt-library { color: #3ea6ff; }
        .cyt-btn.cyt-removed, .cyt-btn.cyt-offline, .cyt-btn.cyt-error, .cyt-btn.cyt-outdated { color: #ff8a80; }
        .cyt-btn.cyt-floating {
            position: fixed; left: 16px; bottom: 16px; z-index: 9999; margin: 0;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
            background: var(--yt-spec-base-background, #0f0f0f);
        }
    `;
    document.head.append(style);

    const button = document.createElement("button");
    button.type = "button";
    button.className = "cyt-btn";

    let videoId = null;
    let state = "checking"; // checking | busy | absent | library | removed | offline | error | outdated

    const LABELS = {
        checking: ["Curated…", "Checking your library"],
        busy: ["Saving…", ""],
        absent: ["+ Curated", "Add this video to your Curated YouTube library"],
        library: ["✓ In Curated", "In your library. Click to open it in Curated YouTube"],
        removed: ["Removed from Curated", "You removed this video before. Click to add it back"],
        offline: ["Curated offline", "Couldn't reach the server. Click to retry (set the URL in the Tampermonkey menu)"],
        error: ["Curated error", "The server answered with an error. Click to retry"],
        outdated: ["Curated: restart server", "The server doesn't know this script's API yet. Restart it to load the new code, then click to retry"]
    };

    function setState(next, detail) {
        state = next;
        const [label, tip] = LABELS[next];
        button.textContent = label;
        button.title = detail ? `${tip}\n${detail}` : tip;
        button.disabled = next === "checking" || next === "busy";
        button.className = `cyt-btn cyt-${next}` + (button.classList.contains("cyt-floating") ? " cyt-floating" : "");
    }

    function showError(err) {
        if (!err.status) return setState("offline", err.message);
        if (err.status === 404) return setState("outdated", err.message);
        setState("error", err.message);
    }

    async function add(force) {
        const id = videoId;
        setState("busy");
        try {
            const result = await api("POST", "/api/videos", { youtube_id: id, title: currentTitle(), force });
            if (id === videoId) setState(result.status === "library" ? "library" : "absent");
        } catch (err) {
            if (id !== videoId) return;
            if (err.status === 409) setState("removed");
            else showError(err);
        }
    }

    button.addEventListener("click", () => {
        if (!videoId) return;
        switch (state) {
            case "absent":
                return add(false);
            case "library":
                return GM_openInTab(`${server()}/watch/${encodeURIComponent(videoId)}`, { active: true });
            case "removed":
                if (confirm("You removed this video from Curated YouTube before. Add it back to your library?")) add(true);
                return;
            case "offline": case "error": case "outdated":
                return refresh();
        }
    });

    // ---- Placement and navigation ----
    //
    // YouTube is a single-page app: moving between videos doesn't reload the page, and
    // the watch-page markup is created lazily. So on every navigation, re-check the
    // video id, wait (briefly) for the anchor to exist, and move the button there.

    let placeTimer = null;

    function place() {
        clearInterval(placeTimer);
        if (!videoId) return button.remove();

        let tries = 0;
        const attempt = () => {
            const anchor = findAnchor();
            if (anchor) {
                button.classList.remove("cyt-floating");
                if (button.parentNode !== anchor) anchor.append(button);
                return true;
            }
            if (++tries >= 20) { // ~5s: give up and float
                button.classList.add("cyt-floating");
                if (button.parentNode !== document.body) document.body.append(button);
                return true;
            }
            return false;
        };
        if (!attempt()) placeTimer = setInterval(() => attempt() && clearInterval(placeTimer), 250);
    }

    async function refresh() {
        videoId = currentVideoId();
        place();
        if (!videoId) return;

        const id = videoId;
        setState("checking");
        try {
            const { status } = await api("GET", `/api/videos/${encodeURIComponent(id)}/status`);
            if (id === videoId) setState(status);
        } catch (err) {
            if (id === videoId) showError(err);
        }
    }

    let lastUrl = null;
    function onNavigate() {
        if (location.href === lastUrl) return;
        lastUrl = location.href;
        refresh();
    }

    document.addEventListener("yt-navigate-finish", onNavigate);
    window.addEventListener("popstate", onNavigate);
    setInterval(onNavigate, 1000); // fallback in case YouTube renames its events
    onNavigate();
})();

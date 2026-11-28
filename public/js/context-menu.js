// Right-click (or long-press) a video card to save it to playlists.
// Shift+right-click still opens the browser's own menu.
//
// Fires a "playlist-membership" event on the card when membership changes:
//   detail: { playlistId, youtubeId, added }

(() => {
    const menu = document.createElement("div");
    menu.className = "ctx-menu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    document.body.append(menu);

    let currentCard = null;

    // Pages with <body data-ctx-close-on-pick> close the menu once a playlist is ticked or created.
    const closeOnPick = "ctxCloseOnPick" in document.body.dataset;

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

    function notify(playlistId, added, name) {
        currentCard?.dispatchEvent(new CustomEvent("playlist-membership", {
            bubbles: true,
            detail: { playlistId: Number(playlistId), youtubeId: currentCard.dataset.id, added, name }
        }));
    }

    function el(tag, props = {}, ...children) {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    }

    function playlistItem(p, youtubeId) {
        const box = el("input", { type: "checkbox", checked: p.has_video });
        box.dataset.pid = p.id;
        box.addEventListener("change", async () => {
            const url = `/api/playlists/${p.id}/videos/${encodeURIComponent(youtubeId)}`;
            try {
                await api(box.checked ? "PUT" : "DELETE", url);
                notify(p.id, box.checked, p.name);
                if (closeOnPick) hide();
            } catch (err) {
                box.checked = !box.checked;
                alert("Could not update playlist: " + err.message);
            }
        });
        const label = el("label", { className: "ctx-item" }, box, " ", p.name);
        if (p.exclude_from_recommendations) label.append(" ", el("span", { className: "badge" }, "hidden"));
        return el("li", {}, label);
    }

    function render(playlists, youtubeId, title) {
        const list = el("ul", { className: "ctx-list" });
        if (playlists.length === 0) {
            list.append(el("li", { className: "meta ctx-empty" }, "No playlists yet"));
        }
        for (const p of playlists) list.append(playlistItem(p, youtubeId));

        const input = el("input", { name: "name", placeholder: "New playlist…", required: true, maxLength: 100 });
        const form = el("form", { className: "ctx-new" }, input, el("button", { type: "submit" }, "Create"));
        form.addEventListener("submit", async e => {
            e.preventDefault();
            const name = input.value.trim();
            if (!name) return;
            try {
                const p = await api("POST", "/api/playlists", { name, youtube_id: youtubeId });
                let box = list.querySelector(`input[data-pid="${p.id}"]`);
                if (!box) {
                    list.querySelector(".ctx-empty")?.remove();
                    list.append(playlistItem({ ...p, has_video: true }, youtubeId));
                } else {
                    box.checked = true;
                }
                notify(p.id, true, p.name);
                input.value = "";
                if (closeOnPick) hide();
            } catch (err) {
                alert("Could not create playlist: " + err.message);
            }
        });

        const open = el("a", {
            className: "ctx-item ctx-link",
            href: `/watch/${encodeURIComponent(youtubeId)}`,
            target: "_blank",
            rel: "noopener"
        }, "Open in new tab");
        open.addEventListener("click", hide);

        menu.replaceChildren(
            el("div", { className: "ctx-title", title }, title),
            el("div", { className: "ctx-heading" }, "Save to playlist"),
            list,
            form,
            el("hr"),
            open
        );
    }

    function place(x, y) {
        menu.hidden = false;
        const { innerWidth: w, innerHeight: h } = window;
        const r = menu.getBoundingClientRect();
        menu.style.left = Math.max(8, Math.min(x, w - r.width - 8)) + "px";
        menu.style.top = Math.max(8, Math.min(y, h - r.height - 8)) + "px";
    }

    function hide() {
        menu.hidden = true;
        currentCard = null;
    }

    document.addEventListener("contextmenu", async e => {
        const card = e.target.closest(".card[data-id]");
        if (!card || e.shiftKey || card.classList.contains("removed")) return;
        e.preventDefault();

        currentCard = card;
        const youtubeId = card.dataset.id;
        const title = card.querySelector(".title")?.textContent.trim() || youtubeId;

        menu.replaceChildren(el("div", { className: "meta ctx-empty" }, "Loading…"));
        place(e.clientX, e.clientY);

        try {
            const playlists = await api("GET", `/api/videos/${encodeURIComponent(youtubeId)}/playlists`);
            if (currentCard !== card) return; // menu was closed or reopened elsewhere
            render(playlists, youtubeId, title);
            place(e.clientX, e.clientY); // re-clamp now that the size is known
        } catch (err) {
            menu.replaceChildren(el("div", { className: "meta ctx-empty" }, "Could not load playlists."));
        }
    });

    document.addEventListener("pointerdown", e => {
        if (!menu.hidden && !menu.contains(e.target)) hide();
    });
    document.addEventListener("keydown", e => {
        if (e.key === "Escape" && !menu.hidden) hide();
    });
    window.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", hide);
})();

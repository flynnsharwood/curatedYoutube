CREATE TABLE IF NOT EXISTS videos (
    youtube_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,

    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    recommendation_weight REAL NOT NULL DEFAULT 1.0,

    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS watch_history (
    youtube_id TEXT PRIMARY KEY
        REFERENCES videos(youtube_id)
        ON DELETE CASCADE,

    watch_count INTEGER NOT NULL DEFAULT 0,
    last_watched TIMESTAMPTZ
);

-- Soft delete: removed from the homepage / library but restorable from Trash.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS playlists (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS playlist_videos (
    playlist_id INTEGER NOT NULL
        REFERENCES playlists(id)
        ON DELETE CASCADE,
    youtube_id TEXT NOT NULL
        REFERENCES videos(youtube_id)
        ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (playlist_id, youtube_id)
);

-- Videos in an excluded playlist never appear on the recommendations page.
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS exclude_from_recommendations BOOLEAN NOT NULL DEFAULT FALSE;

-- Videos you removed. Survives permanent deletion so re-imports can be refused.
-- A video leaves this list only when restored or explicitly allowed again.
CREATE TABLE IF NOT EXISTS removed_videos (
    youtube_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    removed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- times it was blocked from being added again
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMPTZ
);

-- Everything currently in Trash counts as removed.
INSERT INTO removed_videos (youtube_id, title, removed_at)
SELECT youtube_id, title, deleted_at FROM videos WHERE deleted_at IS NOT NULL
ON CONFLICT (youtube_id) DO NOTHING;

-- Channel and hashtags, fetched from YouTube in the background (lib/metadata.js).
-- metadata_fetched_at IS NULL means "not fetched yet".
ALTER TABLE videos ADD COLUMN IF NOT EXISTS channel_name TEXT;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS channel_id TEXT;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS hashtags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE videos ADD COLUMN IF NOT EXISTS metadata_fetched_at TIMESTAMPTZ;

// Weighted random recommendations.
//
// Each video gets a score:
//   weight
//   × novelty  = 1 / (1 + 0.3 × watch_count)      (often-watched videos fade)
//   × recency  = 1 - e^(-hours_since_watch / 48)  (just-watched videos rest a few days)
// Then we sample without replacement in proportion to score
// (Efraimidis–Spirakis: key = random^(1/score), take the largest keys).

const RECENCY_HALF_LIFE_HOURS = 48;
const NOVELTY_PENALTY = 0.3;

function score(video, now = Date.now()) {
    const weight = Math.max(0, Number(video.recommendation_weight) || 0);
    const count = Number(video.watch_count) || 0;
    const novelty = 1 / (1 + NOVELTY_PENALTY * count);

    let recency = 1;
    if (video.last_watched) {
        const hours = (now - new Date(video.last_watched).getTime()) / 36e5;
        recency = 1 - Math.exp(-Math.max(0, hours) / RECENCY_HALF_LIFE_HOURS);
    }

    return weight * novelty * recency;
}

function recommend(videos, limit = 24) {
    const now = Date.now();
    return videos
        .map(v => ({ v, s: score(v, now) }))
        .filter(x => x.s > 0)
        .map(x => ({ v: x.v, key: Math.pow(Math.random(), 1 / x.s) }))
        .sort((a, b) => b.key - a.key)
        .slice(0, limit)
        .map(x => x.v);
}

module.exports = { recommend, score };

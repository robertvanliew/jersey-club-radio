// Shared rules for the two live lists, /dance-videos and /new-releases. Used by the pages in
// the app and by scripts/prerender-charts.mjs, which writes the same lists into the HTML.

/** Words that mark a video as beat-making or talk content rather than dancing */
export const DANCE_BLOCKLIST = [
  'type beat', 'typebeat', 'beat maker', 'beatmaker', 'instrumental',
  'fl studio', 'ableton', 'producer', 'production', 'cookup', 'cook up',
  'sample pack', 'drum kit', 'loop kit', 'free beat', 'beat for sale',
  'beat tape', 'beat tutorial', 'making a beat', 'making beats',
  'studio session', 'music production', 'podcast', 'interview',
  'unboxing', 'review', 'reaction video', 'lyrics', 'karaoke',
];

export function isBeatContent(title) {
  const t = String(title || '').toLowerCase();
  return DANCE_BLOCKLIST.some(kw => t.includes(kw)) || /\bbeats?\b/.test(t);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
/** YouTube titles arrive HTML-encoded (&quot;, &#39;): turn them back into plain text */
export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (m, e) => {
    if (ENTITIES[e.toLowerCase()]) return ENTITIES[e.toLowerCase()];
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return m;
  });
}

/** Hashtags make a title unreadable in a list: drop them and tidy the spacing */
export function cleanTitle(s) {
  return decodeEntities(s).replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s*\|\|\s*/g, ' ').replace(/\s{2,}/g, ' ').replace(/[\s|:,-]+$/, '').trim();
}

const time = iso => Date.parse(iso || '') || 0;

/** The newest dance videos worth listing: no beat content, newest first */
export function pickDanceVideos(videos, max = 30) {
  return (videos || [])
    .filter(v => v && v.videoId && /\p{L}/u.test(cleanTitle(v.title)) && !isBeatContent(v.title))
    .sort((a, b) => time(b.publishedAt) - time(a.publishedAt))
    .slice(0, max);
}

/** New releases: the server's SoundCloud picks, else the station's newest SoundCloud tracks */
export function pickNewReleases(data, max = 30) {
  const sc = list => (list || []).filter(t => t && t.source === 'soundcloud' && t.snippet?.title);
  const releases = sc(data?.newReleases);
  const list = releases.length ? releases : sc(data?.tracks).filter(t => time(t.snippet.publishedAt) > 0);
  return [...list].sort((a, b) => time(b.snippet.publishedAt) - time(a.snippet.publishedAt)).slice(0, max);
}

/** The crawler-readable text above each list on the prerendered page */
export const FEED_ABOUT = {
  '/new-releases': [
    'The newest Jersey club tracks in rotation on Jersey Club Radio, newest first: originals, remixes and the flips that turn R&B, rap and pop hits into Jersey club, with the triplet kicks, chopped vocals and bed squeaks the Newark sound is known for.',
    'Every track below plays free on the 24/7 station. Each one links to its SoundCloud page, so you can follow the producer, repost it or save it to a playlist.',
  ],
  '/dance-videos': [
    'Jersey club grew up on the dance floor. From Newark teen parties and skating rinks to YouTube and TikTok, dancers built the moves that go with the music: the Running Man, the Sexy Walk, the Pattycake and the Bunny Hop.',
    'This page collects the newest Jersey club dance videos and shorts from YouTube, newest first, and refreshes every few hours. Beat-making videos, tutorials and reactions are left out, so it stays about the dancing.',
  ],
};

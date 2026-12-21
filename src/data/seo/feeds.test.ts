import { describe, it, expect } from 'vitest';
import { isBeatContent, decodeEntities, cleanTitle, pickDanceVideos, pickNewReleases, FEED_ABOUT } from './feeds.mjs';

const sc = (title: string, publishedAt: string) => ({ source: 'soundcloud', snippet: { title, publishedAt } });
const yt = (title: string, publishedAt: string) => ({ source: 'youtube', snippet: { title, publishedAt } });

describe('dance videos', () => {
  it('leaves out beat-making videos', () => {
    expect(isBeatContent('Jersey Club Type Beat "RIVAL"')).toBe(true);
    expect(isBeatContent('making beats in FL Studio')).toBe(true);
    expect(isBeatContent('Jersey club dance challenge')).toBe(false);
  });
  it('lists the newest dance videos first, without beat content', () => {
    const list = pickDanceVideos([
      { videoId: 'a', title: 'Old dance', publishedAt: '2026-01-01T00:00:00Z' },
      { videoId: 'b', title: 'Free beat for sale', publishedAt: '2026-12-01T00:00:00Z' },
      { videoId: 'c', title: 'New dance', publishedAt: '2026-12-02T00:00:00Z' },
      { title: 'No id', publishedAt: '2026-12-03T00:00:00Z' },
      { videoId: 'd', title: '🏬👖💃 #jerseyclub', publishedAt: '2026-12-04T00:00:00Z' },
    ]);
    expect(list.map(v => v.videoId)).toEqual(['c', 'a']);
  });
  it('caps the list', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ videoId: String(i), title: `Dance ${i}`, publishedAt: '2026-12-01T00:00:00Z' }));
    expect(pickDanceVideos(many)).toHaveLength(30);
  });
});

describe('titles', () => {
  it('decodes the entities YouTube sends', () => {
    expect(decodeEntities('Mdot 59 &quot;RIVAL&quot; &amp; more &#39;26 &#x2764;')).toBe('Mdot 59 "RIVAL" & more \'26 ❤');
  });
  it('drops hashtags and trailing separators', () => {
    expect(cleanTitle('Mood cause Christmas is almost here: || #k1ngkell #jerseyclub #fyp')).toBe('Mood cause Christmas is almost here');
  });
});

describe('new releases', () => {
  it('uses the server picks when it has SoundCloud ones', () => {
    const data = { newReleases: [sc('Pick', '2026-01-01T00:00:00Z'), yt('Video', '2026-12-01T00:00:00Z')], tracks: [sc('Station', '2026-12-01T00:00:00Z')] };
    expect(pickNewReleases(data).map(t => t.snippet.title)).toEqual(['Pick']);
  });
  it('falls back to the station\'s newest SoundCloud tracks when the picks are all YouTube', () => {
    const data = { newReleases: [yt('Video', '2026-12-01T00:00:00Z')], tracks: [sc('Older', '2026-02-01T00:00:00Z'), sc('Newer', '2026-08-01T00:00:00Z'), sc('No date', '')] };
    expect(pickNewReleases(data).map(t => t.snippet.title)).toEqual(['Newer', 'Older']);
  });
  it('is empty when there is nothing to show', () => {
    expect(pickNewReleases({})).toEqual([]);
  });
});

it('has page text for both lists', () => {
  expect(FEED_ABOUT['/new-releases'].length).toBeGreaterThan(0);
  expect(FEED_ABOUT['/dance-videos'].length).toBeGreaterThan(0);
});

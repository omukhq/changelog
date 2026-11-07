// Reads each app's update feed on dl.omuk.dev and records any version not
// seen before. data/<slug>.json keeps every release; apps/<slug>.md and the
// README are written from it. Run: node update.mjs
//
// The Android feeds need the download server's token in UPDATE_TOKEN. Without
// it, those feeds are skipped and nothing is lost: they are read on a later run.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DL = 'https://dl.omuk.dev';
const TOKEN = process.env.UPDATE_TOKEN ?? '';
const feeds = JSON.parse(readFileSync(join(here, 'feeds.json'), 'utf8'));

/** "Tue, 03 Nov 2026 13:02:09 +0600" or epoch ms → "2026-11-03". */
function isoDate(value) {
  const ms = typeof value === 'number' ? value : Date.parse(value ?? '');
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** The newest <item> of a Sparkle appcast. Its notes are a Markdown list. */
function fromAppcast(xml) {
  const item = xml.match(/<item>([\s\S]*?)<\/item>/)?.[1];
  const version = item?.match(/<sparkle:shortVersionString>([^<]+)</)?.[1]?.trim();
  if (!item || !version) return null;
  const description =
    item.match(/<description[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/)?.[1] ?? '';
  const lines = description.split('\n').map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => l.startsWith('- ') || l.startsWith('* '));
  const notes = bullets.length > 0 ? bullets.map((l) => l.slice(2)) : lines;
  return { version, date: isoDate(item.match(/<pubDate>([^<]+)</)?.[1]), notes };
}

/** An Android OTA latest.json. Its notes are {title, body} items or one string. */
function fromOta(json) {
  const data = JSON.parse(json);
  if (!data.versionName) return null;
  const notes = Array.isArray(data.notes)
    ? data.notes.filter((n) => n.title).map((n) => (n.body ? `**${n.title}** ${n.body}` : n.title))
    : typeof data.notes === 'string' && data.notes.trim()
      ? [data.notes.trim()]
      : [];
  return { version: data.versionName, date: isoDate(data.releasedAt), notes };
}

async function read(feed) {
  if (feed.kind === 'ota' && !TOKEN) return null;
  const res = await fetch(`${DL}/${feed.path}`, {
    headers: feed.kind === 'ota' ? { Authorization: `Bearer ${TOKEN}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${feed.path}: HTTP ${res.status}`);
  const text = await res.text();
  return feed.kind === 'appcast' ? fromAppcast(text) : fromOta(text);
}

const dataFile = (slug) => join(here, 'data', `${slug}.json`);
const load = (slug) => (existsSync(dataFile(slug)) ? JSON.parse(readFileSync(dataFile(slug), 'utf8')) : []);

let added = 0;
for (const feed of feeds) {
  let release;
  try {
    release = await read(feed);
  } catch (error) {
    console.warn(`Skipped ${feed.path}: ${error.message}`);
    continue;
  }
  if (!release) continue;
  const all = load(feed.slug);
  if (all.some((r) => r.platform === feed.platform && r.version === release.version)) continue;
  all.push({ platform: feed.platform, ...release, date: release.date ?? new Date().toISOString().slice(0, 10) });
  all.sort((a, b) => b.date.localeCompare(a.date));
  writeFileSync(dataFile(feed.slug), `${JSON.stringify(all, null, 2)}\n`);
  console.log(`Added ${feed.name} ${release.version} for ${feed.platform}`);
  added++;
}

// The Markdown pages, written fresh from the data every run.
const apps = [...new Map(feeds.map((f) => [f.slug, f])).values()];
const rows = [];
for (const app of apps) {
  const all = load(app.slug);
  const platforms = [...new Set(feeds.filter((f) => f.slug === app.slug).map((f) => f.platform))].join(' and ');
  const latest = all[0];
  rows.push(
    `| [${app.name}](apps/${app.slug}.md) | ${platforms} | ${latest ? `${latest.version} (${latest.date})` : 'No release recorded yet'} |`,
  );
  const body = all
    .map((r) => {
      const label = platforms.includes(' and ') ? ` for ${r.platform}` : '';
      const notes = r.notes.length > 0 ? r.notes.map((n) => `- ${n}`).join('\n') : '- No notes.';
      return `## ${r.version}${label}\n\n<sub>${r.date}</sub>\n\n${notes}`;
    })
    .join('\n\n');
  writeFileSync(
    join(here, 'apps', `${app.slug}.md`),
    `# ${app.name} release notes\n\n${app.name} for ${platforms}. Download it from [omuk.dev/${app.slug}](https://omuk.dev/${app.slug}/).\n\n${body || 'No release recorded yet.'}\n`,
  );
}
writeFileSync(
  join(here, 'README.md'),
  `# Release notes

What changed in each version of [Omuk](https://omuk.dev)'s apps. A daily job reads the apps' update feeds and adds each new version here.

| App | Platform | Latest |
|---|---|---|
${rows.join('\n')}

Found a bug? [Report it](https://github.com/omukhq/feedback/issues/new/choose), or use the form at [omuk.dev/support](https://omuk.dev/support/).
`,
);
console.log(`${added} new release(s).`);

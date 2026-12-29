import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// The colours, corners and small sizes of the site are named once, in AppTheme.svelte. See
// "Shared interface language" in docs/BRANDING.md.
const root = new URL('../src/', import.meta.url);
/** Pictures drawn in CSS, black around a video, and signs that lie on a picture. */
const DRAWN = /(ConcertScenery|Ambience|ReactionSky|AppTheme)\.svelte$/;
const ALLOWED = /^(#000|#fff|#[0-9a-f]{4}|#[0-9a-f]{8})$/i;

test('pages and components use the shared colours and corners', () => {
  const found: string[] = [];
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.svelte') || DRAWN.test(name)) continue;
    const text = readFileSync(new URL(name.replaceAll('\\', '/'), root), 'utf8');
    const style = text.slice(text.indexOf('<style'));
    if (style === text.slice(-1)) continue;
    for (const [line, property, value] of style.matchAll(/^\s*([a-z-]+): ([^;{}]+);/gm)) {
      const colours = value!.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
      if (!value!.includes('gradient(') && colours.some((one) => !ALLOWED.test(one)))
        found.push(`${name}: ${line!.trim()}`);
      if (property === 'border-radius' && /^([5-9]|1\d|2\d)px$/.test(value!))
        found.push(`${name}: ${line!.trim()}`);
    }
  }
  assert.deepEqual(found, []);
});

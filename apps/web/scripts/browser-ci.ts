import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const web = fileURLToPath(new URL('../', import.meta.url));
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const extendedPack = 'tests/game-pack.browser.ts';
const independentPaths = new Set([
  'CHANGELOG.md',
  'lib/releases.json',
  'scripts/rooms.test.ts',
  'services/core/src/room-state.ts',
  'services/core/tests/rooms.test.ts',
  'apps/web/src/lib/concert/concert-audio.ts',
  'apps/web/src/lib/rooms/RoomAudio.svelte',
  'apps/web/src/lib/rooms/RoomDirectory.svelte',
  'apps/web/src/lib/rooms/player-intent.ts',
  'apps/web/src/lib/rooms/room-client.ts',
  'apps/web/src/lib/ui/AppTheme.svelte',
  'apps/web/src/lib/ui/TheaterToggle.svelte',
  'apps/web/src/routes/+page.svelte',
  'apps/web/src/routes/discord/+page.svelte',
  'apps/web/tests/concert-audio.test.ts',
  'apps/web/tests/player-intent.test.ts',
  'apps/web/tests/room-client.test.ts',
  'apps/web/tests/discord.browser.ts',
  'apps/web/tests/directory.browser.ts',
  'apps/web/tests/player.browser.ts',
  'apps/web/tests/room-stream.browser.ts',
  'apps/web/tests/scenery.browser.ts',
  'apps/web/scripts/browser-ci.ts',
  'apps/web/tests/browser-ci.test.ts',
]);

/** Only the extended pack is optional; all other browser journeys stay enabled. */
export function browserArguments(command: string, event: string, paths: string[] | null) {
  const [node, test, ...args] = command.trim().split(/\s+/);
  if (node !== 'node' || test !== '--test' || !args.includes(extendedPack))
    throw new Error('Update the CI selector for the canonical browser test command.');
  const independent =
    (event === 'pull_request' || event === 'push') &&
    paths !== null &&
    paths.length > 0 &&
    paths.every((path) => independentPaths.has(path) || path.startsWith('docs/'));
  return ['--test', ...args.filter((arg) => !independent || arg !== extendedPack)];
}

/**
 * CI runs the browser files in three parallel jobs. Node's index-based --test-shard
 * put the slowest files together, so the groups are explicit and balanced by
 * measured time. A file that is not listed runs in the last group, never nowhere.
 */
export const BROWSER_GROUPS: readonly (readonly string[])[] = [
  ['tests/player.browser.ts'],
  [
    'tests/room-stream.browser.ts',
    'tests/discord.browser.ts',
    'tests/scenery.browser.ts',
    'tests/directory.browser.ts',
    'tests/audio-settings.browser.ts',
    'tests/room-view.browser.ts',
    'tests/room-layout.browser.ts',
    'tests/room-history.browser.ts',
  ],
  [],
];

export function shardFiles(args: string[], value: string | undefined): string[] {
  if (!value) return args;
  const match = /^([1-3])\/3$/.exec(value);
  if (!match) throw new Error('BROWSER_SHARD must be 1/3, 2/3 or 3/3.');
  const index = Number(match[1]) - 1,
    listed = new Set(BROWSER_GROUPS.flat());
  return args.filter(
    (arg) =>
      !arg.endsWith('.browser.ts') ||
      BROWSER_GROUPS[index].includes(arg) ||
      (index === BROWSER_GROUPS.length - 1 && !listed.has(arg)),
  );
}

export function changedPaths(base: string, head: string, repo = repository): string[] | null {
  if (![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha))) return null;
  const diff = spawnSync('git', ['diff', '--no-renames', '--name-only', '-z', base, head], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return diff.status === 0 && !diff.error ? diff.stdout.split('\0').filter(Boolean) : null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { scripts } = JSON.parse(readFileSync(`${web}/package.json`, 'utf8'));
  const args = browserArguments(
    scripts['test:browser'],
    process.env.CI_EVENT_NAME ?? '',
    changedPaths(process.env.CI_BASE_SHA ?? '', process.env.CI_HEAD_SHA ?? ''),
  );
  console.log(
    args.includes(extendedPack)
      ? 'Browser scope: full suite, including the eight-round pack.'
      : 'Browser scope: playback and presentation; only the unrelated eight-round pack is omitted.',
  );
  const files = shardFiles(args, process.env.BROWSER_SHARD);
  if (process.env.BROWSER_SHARD)
    console.log(
      'Browser shard ' +
        process.env.BROWSER_SHARD +
        ': ' +
        files.filter((f) => f.endsWith('.browser.ts')).join(', '),
    );
  const result = spawnSync(process.execPath, files, {
    cwd: web,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

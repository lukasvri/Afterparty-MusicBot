import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { browserArguments, changedPaths, shardArguments } from '../scripts/browser-ci.ts';

const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const command = scripts['test:browser'] as string;
const pack = 'tests/game-pack.browser.ts';
const full = command.trim().split(/\s+/).slice(1);

test('manual runs and unknown events always retain the canonical full browser suite', () => {
  for (const event of ['workflow_dispatch', ''])
    assert.deepEqual(browserArguments(command, event, ['docs/README.md']), full);
});

test('directory-only changes omit only the extended pack on PR and main', () => {
  for (const event of ['pull_request', 'push']) {
    const paths = [
      'apps/web/src/lib/rooms/RoomDirectory.svelte',
      'apps/web/tests/directory.browser.ts',
    ];
    assert.deepEqual(
      browserArguments(command, event, paths),
      full.filter((arg) => arg !== pack),
    );
    assert.deepEqual(browserArguments(command, event, [...paths, 'lib/types.ts']), full);
  }
});

test('music presentation changes omit only the extended pack, preserving game smoke and audio', () => {
  const args = browserArguments(command, 'pull_request', [
    'apps/web/src/lib/rooms/RoomAudio.svelte',
    'apps/web/src/lib/ui/AppTheme.svelte',
    'services/core/src/room-state.ts',
    'docs/UI_REVIEW.md',
  ]);
  assert.deepEqual(
    args,
    full.filter((arg) => arg !== pack),
  );
  assert(args.includes('tests/games.browser.ts'));
  assert(args.includes('tests/game-night.browser.ts'));
  assert(args.includes('tests/game-audio.browser.ts'));
  assert(args.includes('--test-concurrency=2'));
});

test('game, dependency, shared, workflow and unknown changes retain the full pack', () => {
  for (const path of [
    'apps/web/src/lib/games/game-client.ts',
    'services/core/src/guess-game.ts',
    'services/core/src/protocol.ts',
    'apps/web/tests/game-pack.browser.ts',
    'package-lock.json',
    'apps/web/package.json',
    '.github/workflows/core.yml',
    'lib/types.ts',
    'unknown.ts',
  ])
    assert.deepEqual(
      browserArguments(command, 'pull_request', ['apps/web/src/lib/rooms/RoomAudio.svelte', path]),
      full,
      path,
    );
});

test('missing, empty and invalid diffs cannot reduce browser coverage', () => {
  for (const event of ['pull_request', 'push'])
    for (const paths of [null, []]) assert.deepEqual(browserArguments(command, event, paths), full);
  assert.equal(changedPaths('', ''), null);
  assert.equal(changedPaths('--help', 'a'.repeat(40)), null);
  assert.equal(changedPaths('a'.repeat(40), 'b'.repeat(40)), null);
});

test('a changed command contract cannot silently drop browser tests', () => {
  assert.throws(() => browserArguments('npm test', 'pull_request', ['docs/README.md']));
  assert.throws(() => browserArguments('node --test tests/games.browser.ts', 'pull_request', []));
});

test('renaming a game file into a playback path cannot hide its game change', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'afterparty-ci-scope-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '.');
    git(
      '-c',
      'user.name=CI fixture',
      '-c',
      'user.email=ci@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'fixture',
    );
    return git('rev-parse', 'HEAD');
  };
  const before = 'apps/web/src/lib/games/game-client.ts';
  const after = 'apps/web/src/lib/rooms/RoomAudio.svelte';
  git('init', '-q');
  mkdirSync(join(repo, 'apps/web/src/lib/games'), { recursive: true });
  mkdirSync(join(repo, 'apps/web/src/lib/rooms'), { recursive: true });
  writeFileSync(join(repo, before), 'identical fixture');
  const base = commit();
  renameSync(join(repo, before), join(repo, after));
  const head = commit();
  const paths = changedPaths(base, head, repo);
  assert(paths?.includes(before));
  assert(paths?.includes(after));
  assert.deepEqual(browserArguments(command, 'pull_request', paths), full);
});

test('CI shards map to Node test sharding and reject malformed values', () => {
  assert.deepEqual(shardArguments(undefined), []);
  assert.deepEqual(shardArguments(''), []);
  assert.deepEqual(shardArguments('2/3'), ['--test-shard=2/3']);
  for (const value of ['0/3', '4/3', '1/0', '1', 'a/b', '1/3 '])
    assert.throws(() => shardArguments(value), /BROWSER_SHARD/);
});

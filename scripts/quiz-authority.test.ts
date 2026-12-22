import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

class ApiError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
function load(path: string, modules: Record<string, unknown>) {
  const exports: Record<string, unknown> = {};
  runInNewContext(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require: (name: string) => modules[name] ?? assert.fail('Unexpected module: ' + name) });
  return exports;
}
function fixture() {
  const f = { session: null as { token_cipher: string } | null, calls: [] as unknown[][], limits: [] as unknown[][],
    answer: async (): Promise<unknown> => ({ signedIn: true }) };
  const server = { ApiError,
    body: async (request: Request) => request.json(),
    fail: (status: number, message: string) => { throw new ApiError(status, message); },
    limit: async (...args: unknown[]) => { f.limits.push(args); },
    api: async (run: () => Promise<unknown>) => { try { return { status: 200, data: await run() }; }
      catch (error) { const { status, message } = error as ApiError; return { status, data: { error: message } }; } } };
  const core = { coreUrl: () => 'https://core.example', coreRequest: async (...args: unknown[]) => { f.calls.push(args); return f.answer(); } };
  const input = load('../lib/quiz-server.ts', { '@/lib/server': server, '@/lib/core-server': core,
    '@/lib/discord-auth': { discordSession: async () => f.session } });
  const { POST } = load('../lib/api/quiz/route.ts', { '@/lib/server': server, '@/lib/core-server': core, '@/lib/quiz-server': input }) as {
    POST: (request: Request) => Promise<{ status: number; data: Record<string, unknown> }> };
  const call = async (fields: Record<string, unknown>) => structuredClone(await POST(new Request('https://site.example/api/quiz', {
    method: 'POST', body: JSON.stringify(fields), headers: { 'Content-Type': 'application/json' } })));
  return { f, call };
}

test('a signed-out visitor never reaches Core, and an expired sign-in reads as signed out', async () => {
  const { f, call } = fixture();
  for (const action of ['read', 'start', 'answer', 'stop'])
    assert.deepEqual(await call({ action, tokenCipher: 'forged' }), { status: 200, data: { signedIn: false } });
  assert.deepEqual(f.calls, []);
  f.session = { token_cipher: 'sealed' };
  f.answer = async () => { throw Object.assign(Error('expired'), { status: 401 }); };
  assert.deepEqual(await call({ action: 'read' }), { status: 200, data: { signedIn: false } });
});

test('only the signed-in grant and the fields of the action are passed on', async () => {
  const { f, call } = fixture();
  f.session = { token_cipher: 'sealed' };
  const forged = { tokenCipher: 'forged', user: '1', userId: '1', points: 9999, guildId: '2', version: 'v', pack: 'edm', rounds: 5,
    game: 'g', round: 1, choice: 2 };
  for (const [action, fields] of Object.entries({ read: { version: 'v' }, start: { pack: 'edm', rounds: 5 },
    answer: { game: 'g', round: 1, choice: 2 }, stop: { game: 'g' } })) {
    await call({ action, ...forged });
    const [path, method, input] = structuredClone(f.calls.at(-1)!);
    assert.deepEqual([path, method, input], ['/v1/quiz', 'POST', { action, tokenCipher: 'sealed', ...fields }]);
  }
  assert.equal((await call({ action: 'admin' })).status, 400);
  await call({ action: 'answer', game: { $ne: 1 }, round: ['1'], choice: null });
  assert.deepEqual(structuredClone(f.calls.at(-1)![2]), { action: 'answer', tokenCipher: 'sealed' });
  // Waiting for news costs no database write. Actions are limited.
  f.limits.length = 0;
  await call({ action: 'read', version: 'v' });
  assert.equal(f.limits.length, 0);
  await call({ action: 'stop', game: 'g' });
  assert.equal(f.limits.length, 1);
});

test('a refusal is explained, and a broken connection says nothing about the inside', async () => {
  const { f, call } = fixture();
  f.session = { token_cipher: 'sealed' };
  f.answer = async () => { throw Object.assign(Error('That round is over.'), { status: 400 }); };
  assert.deepEqual(await call({ action: 'answer' }), { status: 400, data: { error: 'That round is over.' } });
  f.answer = async () => { throw Error('connect ECONNREFUSED 10.0.0.1'); };
  const broken = await call({ action: 'read' });
  assert.equal(broken.status, 503);
  assert.doesNotMatch(String(broken.data.error), /10\.0/);
});

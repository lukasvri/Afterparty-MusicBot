import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { LiveClock } from "../lib/live-clock.ts";
import * as contract from "../services/core/src/bridge-checkpoint.ts";

test("clock estimates use low-latency samples and ignore wall-clock changes", () => {
  let monotonic = 1000;
  const clock = new LiveClock(() => monotonic, 10000);
  assert.equal(clock.age(50000), 0);
  const sent = clock.now();
  monotonic += 100;
  assert.equal(clock.record(sent, 50050), 100);
  assert.equal(clock.age(50000), 100);
  monotonic += 200;
  assert.equal(clock.age(50000), 300);
  // A slow response must not replace the good estimate with a misleading offset.
  assert.equal(clock.record(clock.now() - 1000, 90000), 1000);
  assert.equal(clock.age(50000), 300);
  monotonic += 5000;
  assert.equal(clock.age(50000), 1500);
  assert.equal(clock.record(clock.now(), NaN), null);
  assert.equal(clock.record(clock.now() + 10, 50000), null);
});

test("clock sampling coalesces requests and cancels an outstanding sample on cleanup", async () => {
  const clock = new LiveClock(),
    controller = new AbortController();
  let calls = 0;
  const request: typeof fetch = async (_url, options) => {
    calls++;
    const signal = options!.signal!;
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  };
  const pending = clock.sample(controller.signal, request);
  assert.equal(await clock.sample(controller.signal, request), null);
  assert.equal(calls, 1);
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(await clock.sample(controller.signal, request), null);
  assert.equal(calls, 1);
});

test("clock estimation adapts when the old fast network sample expires", () => {
  let monotonic = 1000;
  const clock = new LiveClock(() => monotonic, 10000);
  clock.record(clock.now() - 10, 50000);
  monotonic += 1000;
  clock.record(clock.now() - 500, 90000);
  assert.equal(clock.age(50000), 1005);
  monotonic += 60000;
  clock.record(clock.now() - 500, 90000);
  assert.equal(clock.age(90000), 250);
});

test("a lease-aware age exposes an expired snapshot instead of clamping it to a fresh one", () => {
  let monotonic = 1000;
  const clock = new LiveClock(() => monotonic, 10000);
  clock.record(clock.now(), 50000);
  monotonic += 8000;
  assert.equal(clock.age(50000, 7000), 7000);
  assert.equal(clock.age(NaN, 7000), 0);
  clock.reset();
  assert.equal(clock.age(50000), 0);
  clock.record(clock.now() - 300, 90000);
  assert.equal(clock.age(90000), 150);
});

test("an in-flight sample from a prior Core epoch cannot restore its clock offset", async () => {
  const clock = new LiveClock(() => 1000, 10000);
  let release: (response: Response) => void = () => assert.fail("sample did not start");
  const request: typeof fetch = async () => new Promise<Response>((resolve) => { release = resolve; });
  const pending = clock.sample(new AbortController().signal, request);
  clock.reset();
  release(Response.json({ serverTime: 90000 }));
  assert.equal(await pending, null);
  assert.equal(clock.age(89900), 0);
  assert.equal(await clock.sample(new AbortController().signal, async () => Response.json({ serverTime: 50000 })), 0);
  assert.equal(clock.age(49900), 100);
});

test("malformed clock replies leave the last good estimate intact", async () => {
  const clock = new LiveClock(() => 1000, 10000);
  clock.record(clock.now(), 50000);
  for (const value of [null, {}, { serverTime: "60000" }]) {
    assert.equal(await clock.sample(new AbortController().signal, async (_url, options) => {
      assert.equal(options?.cache, "no-store");
      return Response.json(value);
    }), null);
    assert.equal(clock.age(49900), 100);
  }
});

test("a Core epoch change starts a fresh sample immediately without releasing a newer in-flight sample", async () => {
  const clock = new LiveClock(() => 1000, 10000);
  let calls = 0, oldSignal: AbortSignal | null | undefined;
  let releaseOld!: (response: Response) => void, releaseNew!: (response: Response) => void;
  const old = clock.sample(new AbortController().signal, async (_url, options) => {
    calls++; oldSignal = options?.signal;
    return new Promise<Response>(resolve => { releaseOld = resolve; });
  });
  clock.reset();
  const current = clock.sample(new AbortController().signal, async () => {
    calls++; return new Promise<Response>(resolve => { releaseNew = resolve; });
  });
  try {
    assert.equal(calls, 2, 'the previous epoch cannot block the new lease clock');
    assert.equal(oldSignal?.aborted, true, 'release the retired network request');
    releaseOld(Response.json({ serverTime: 90000 })); assert.equal(await old, null);
    assert.equal(await clock.sample(new AbortController().signal, async () => {
      calls++; return Response.json({ serverTime: 70000 });
    }), null, 'retired cleanup cannot unlock an active replacement sample');
    assert.equal(calls, 2);
    releaseNew(Response.json({ serverTime: 50000 })); assert.equal(await current, 0);
    assert.equal(clock.age(49900), 100);
  } finally {
    releaseOld(Response.json({ serverTime: 90000 }));
    releaseNew?.(Response.json({ serverTime: 50000 }));
    await Promise.all([old, current]);
  }
});

/** A module of the Worker with its imports and its network replaced. */
function worker(path: string, modules: Record<string, unknown>, calls: { url: string; init: RequestInit }[]) {
  const code = ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, unknown> = {};
  runInNewContext(code, { exports, URL, Response, AbortController, AbortSignal, setTimeout, clearTimeout, crypto, TextEncoder,
    require: (name: string) => modules[name] ?? {},
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith("/v1/clock") ? Response.json({ serverTime: 1 }) : new Response("data: {}\n\n");
    } });
  return exports;
}

test("live routes sign their Core calls, follow no redirect and keep the key in the Worker", async () => {
  const key = "synthetic-bridge-key", calls: { url: string; init: RequestInit }[] = [];
  const env: Record<string, string> = { GUTTA_CORE_PUBLIC_URL: "https://core.example", GUTTA_CORE_SITE_ORIGIN: "https://site.example", ADMIN_BRIDGE_KEY: key };
  const load = (path: string, modules: Record<string, unknown>) => worker(path, modules, calls);
  const core = load("lib/core-server.ts", { "cloudflare:workers": { env } });
  const routes = { "@/lib/core-server": core, "@/services/core/src/protocol": { readRoomLead: () => null } };
  for (const name of ["clock", "stream"]) {
    const { GET } = load(`lib/api/realtime/${name}/route.ts`, routes) as { GET: (request: Request) => Promise<Response> };
    const ask = () => GET(new Request(`https://site.example/api/realtime/${name}?room=TESTROOM`, { headers: { Authorization: "Bearer browser" } }));
    const response = await ask(), { init } = calls.at(-1)!;
    assert.equal(response.status, 200);
    assert.deepEqual({ ...(init.headers as Record<string, string>) }, { Origin: "https://site.example", Authorization: "Bearer " + key });
    assert.equal(init.redirect, "manual");
    assert(!(JSON.stringify([...response.headers]) + await response.text()).includes(key));
    // A website without the key still reads what is public.
    delete env.ADMIN_BRIDGE_KEY;
    await ask();
    assert.deepEqual({ ...(calls.at(-1)!.init.headers as Record<string, string>) }, { Origin: "https://site.example" });
    env.ADMIN_BRIDGE_KEY = key;
  }
});

test("live routes tell visitors apart without telling who they are", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const env: Record<string, string> = { GUTTA_CORE_PUBLIC_URL: "https://core.example", ADMIN_BRIDGE_KEY: "synthetic-bridge-key" };
  const core = worker("lib/core-server.ts", { "cloudflare:workers": { env },
    "../services/core/src/bridge-checkpoint.ts": contract }, calls);
  const routes = { "@/lib/core-server": core, "@/services/core/src/protocol": { readRoomLead: () => null } };
  for (const name of ["clock", "stream"]) {
    const { GET } = worker(`lib/api/realtime/${name}/route.ts`, routes, calls) as { GET: (request: Request) => Promise<Response> };
    const visitor = async (address: string) => {
      // What a browser writes itself is worth nothing.
      const headers = { "cf-connecting-ip": address, [contract.LIVE_VISITOR_HEADER]: "f".repeat(32) };
      assert.equal((await GET(new Request(`https://site.example/api/realtime/${name}?room=TESTROOM`, { headers }))).status, 200);
      const sent = JSON.stringify(calls.at(-1));
      assert(!sent.includes(address) && !sent.includes("2001:db8"), "the address stays in the Worker");
      const value = (calls.at(-1)!.init.headers as Record<string, string>)[contract.LIVE_VISITOR_HEADER];
      assert.equal(contract.readLiveVisitor(value), value, "Core can read it");
      assert.notEqual(value, "f".repeat(32));
      return value;
    };
    const home = await visitor("192.0.2.10");
    assert.equal(await visitor("192.0.2.10"), home);
    assert.notEqual(await visitor("192.0.2.11"), home);
    // One home has a whole IPv6 network, and can use as many of its addresses as it wants.
    const network = await visitor("2001:db8:0:7::1");
    assert.equal(await visitor("2001:DB8::7:aaaa:bbbb:cccc:dddd"), network);
    assert.notEqual(await visitor("2001:db8:0:8::1"), network);
    env.ADMIN_BRIDGE_KEY = "another-key";
    assert.notEqual(await visitor("192.0.2.10"), home, "nobody without the key can work it out");
    env.ADMIN_BRIDGE_KEY = "synthetic-bridge-key";
  }
});

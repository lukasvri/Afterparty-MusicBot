import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultSettings, type Settings, type PublicTrack } from './types.ts';
/** SQLite refuses to write: a read-only file, a failing disk or a full one. */
const DISK_ERRORS = new Set([8, 10, 13]);
const SAVE_WARNING_MS = 60000;
/** Commands in memory while the disk is full. A command can be sent again for 30 seconds. */
const UNSAVED_JOBS = 500;
type Job = {
  id: string;
  status: string;
  result: string;
  createdAt: number;
  payload: Record<string, unknown>;
};
export class Store {
  db: DatabaseSync;
  /** Playback goes on without its automatic saves. Set until they have worked for a while. */
  savingFails = false;
  onSaveFailed: (() => void) | null = null;
  private saveFailedAt = 0;
  private saveWarnedAt = -Infinity;
  /** Commands that a full disk did not take. They still run, once, and tell how it went. */
  private unsavedJobs = new Map<string, Job>();
  private statements = new Map<string, StatementSync>();
  /** Reuse fixed SQL across clock ticks without retaining unbounded dynamic statements. */
  prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      if (this.statements.size >= 64) this.statements.delete(this.statements.keys().next().value!);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  constructor(file: string) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY,video TEXT NOT NULL,at INTEGER NOT NULL,sent INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS favorites(id TEXT PRIMARY KEY,author TEXT NOT NULL,name TEXT NOT NULL,query TEXT NOT NULL,UNIQUE(author,name));
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,payload TEXT NOT NULL,status TEXT NOT NULL,result TEXT NOT NULL,at INTEGER NOT NULL,sent INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS history_at ON history(at); CREATE INDEX IF NOT EXISTS history_pending ON history(at) WHERE sent=0; CREATE INDEX IF NOT EXISTS jobs_at ON jobs(at); CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(at) WHERE sent=0 AND status IN ('done','failed','unknown'); CREATE INDEX IF NOT EXISTS jobs_bridge_pending ON jobs(at) WHERE sent=0 AND status IN ('done','failed','unknown') AND json_extract(payload,'$.bridge')=1; UPDATE jobs SET status='unknown',result='The process restarted before the result was confirmed.' WHERE status='processing';`);
  }
  get<T>(key: string, fallback: T): T {
    const row = this.prepare('SELECT value FROM kv WHERE key=?').get(key) as
      { value: string } | undefined;
    try {
      return row ? JSON.parse(row.value) : fallback;
    } catch {
      return fallback;
    }
  }
  set(key: string, value: unknown) {
    this.prepare(
      'INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    ).run(key, JSON.stringify(value));
  }
  /** An answer worth keeping, but not worth losing when the disk is full. */
  cache(key: string, value: unknown) {
    this.trySave(() => this.set(key, value));
  }
  /** One durable order across requests, publisher instances and process restarts. */
  nextBridgeRevision(): number {
    const row = this.prepare(
      `INSERT INTO kv(key,value) VALUES('bridge-publication-revision','1')
       ON CONFLICT(key) DO UPDATE SET value=CAST(json_extract(kv.value,'$')+1 AS TEXT)
       WHERE json_valid(kv.value) AND json_type(kv.value,'$')='integer'
         AND json_extract(kv.value,'$')>=1 AND json_extract(kv.value,'$')<9007199254740991
       RETURNING value`,
    ).get();
    const revision = Number(row?.value);
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new Error('The durable bridge publication counter is invalid or exhausted.');
    return revision;
  }
  transaction(fn: () => void) {
    this.db.exec('SAVEPOINT core_write');
    try {
      fn();
      this.db.exec('RELEASE core_write');
    } catch (error) {
      // A full disk makes SQLite undo everything itself. Trying again would hide why.
      if (this.db.isTransaction) this.db.exec('ROLLBACK TO core_write; RELEASE core_write');
      throw error;
    }
  }
  /**
   * Only for what is saved without anybody waiting for it: the place in a song, the queue, what
   * was played and the caches. Whoever asks for something to be saved must hear that
   * it failed, so settings, favorites and bridge revisions never go through here.
   * False means that nothing was saved.
   */
  trySave(save: () => void): boolean {
    const now = Date.now();
    try {
      save();
      if (this.savingFails && now - this.saveFailedAt >= SAVE_WARNING_MS) this.savingFails = false;
      return true;
    } catch (error) {
      // The extended code keeps the kind of error in its lowest byte.
      if (!DISK_ERRORS.has(Number((error as { errcode?: number }).errcode) & 0xff)) throw error;
      this.savingFails = true;
      this.saveFailedAt = now;
      if (now - this.saveWarnedAt < SAVE_WARNING_MS) return false;
      this.saveWarnedAt = now;
      console.warn('Core cannot save. The disk may be full. The music goes on.');
      this.onSaveFailed?.();
      return false;
    }
  }
  setMany(values: Record<string, unknown>) {
    this.transaction(() => {
      for (const [key, value] of Object.entries(values)) this.set(key, value);
    });
  }
  settings(): Settings {
    return {
      ...defaultSettings,
      ...this.get<Partial<Settings>>('settings', {}),
    };
  }
  record(id: string, video: PublicTrack, at = Date.now()) {
    this.prepare('INSERT OR IGNORE INTO history(id,video,at) VALUES(?,?,?)').run(
      id,
      JSON.stringify(video),
      at,
    );
  }
  history(limit = 20) {
    return this.prepare('SELECT id,video,at FROM history ORDER BY at DESC LIMIT ?')
      .all(limit)
      .map((r) => ({
        id: String(r.id),
        video: JSON.parse(String(r.video)) as PublicTrack,
        at: Number(r.at),
      }));
  }
  events() {
    return this.prepare('SELECT id,video,at FROM history WHERE sent=0 ORDER BY at LIMIT 20')
      .all()
      .map((r) => ({
        id: String(r.id),
        video: JSON.parse(String(r.video)),
        at: Number(r.at),
      }));
  }
  acknowledge(ids: string[]) {
    const q = this.prepare('UPDATE history SET sent=1 WHERE id=?');
    if (ids.length)
      this.transaction(() => {
        for (const id of ids) q.run(id);
      });
  }
  favorites(author?: string) {
    return this.prepare(
      `SELECT id,author,name,query FROM favorites ${author ? 'WHERE author=?' : ''} ORDER BY name`,
    ).all(...(author ? [author] : [])) as {
      id: string;
      author: string;
      name: string;
      query: string;
    }[];
  }
  favorite(author: string, name: string, query: string) {
    this.prepare(
      'INSERT INTO favorites VALUES(?,?,?,?) ON CONFLICT(author,name) DO UPDATE SET query=excluded.query',
    ).run(randomUUID(), author, name.slice(0, 80), query.slice(0, 2000));
  }
  removeFavorite(author: string, name: string) {
    this.prepare('DELETE FROM favorites WHERE author=? AND name=?').run(author, name);
  }
  jobStatus(id: string): { id: string; status: string; result: string } | null {
    const kept = this.unsavedJobs.get(id);
    if (kept) return { id, status: kept.status, result: kept.result };
    const saved = this.prepare('SELECT id,status,result FROM jobs WHERE id=?').get(id);
    return (saved as { id: string; status: string; result: string } | undefined) ?? null;
  }
  private keepJob(job: Job) {
    this.unsavedJobs.set(job.id, job);
    if (this.unsavedJobs.size > UNSAVED_JOBS)
      this.unsavedJobs.delete(this.unsavedJobs.keys().next().value!);
  }
  /** Null means that the command is new and may run. */
  job(id: string, payload: Record<string, unknown>) {
    const previous = this.jobStatus(id);
    if (previous) return previous;
    const createdAt = Date.now();
    const saved = this.trySave(() =>
      this.prepare(
        "INSERT INTO jobs(id,payload,status,result,at) VALUES(?,?,'processing','',?)",
      ).run(id, JSON.stringify(payload), createdAt),
    );
    if (!saved) this.keepJob({ id, status: 'processing', result: '', createdAt, payload });
    return null;
  }
  finishJob(id: string, status: string, result: string) {
    // The bot can be removed from a server while one of its commands still runs.
    if (!this.db.isOpen) return;
    const end = { status, result: result.slice(0, 250) },
      kept = this.unsavedJobs.get(id);
    if (kept) {
      Object.assign(kept, end);
      return;
    }
    const saved = this.trySave(() =>
      this.prepare('UPDATE jobs SET status=?,result=? WHERE id=?').run(end.status, end.result, id),
    );
    if (saved) return;
    const row = this.prepare(
      'SELECT id,payload,status,result,at AS createdAt FROM jobs WHERE id=?',
    ).get(id);
    if (row) this.keepJob({ ...this.readJob(row), ...end });
  }
  private readJob(row: Record<string, unknown>): Job {
    return {
      id: String(row.id),
      status: String(row.status),
      result: String(row.result),
      createdAt: Number(row.createdAt),
      payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
    };
  }
  bridgeResults() {
    return this.prepare(
      "SELECT id,status,result FROM jobs WHERE sent=0 AND status IN ('done','failed','unknown') AND json_extract(payload,'$.bridge')=1 ORDER BY at LIMIT 20",
    )
      .all()
      .map((r) => ({
        id: String(r.id),
        ok: r.status === 'done',
        message: String(r.result),
      }));
  }
  acknowledgeJobs(ids: string[]) {
    const q = this.prepare('UPDATE jobs SET sent=1 WHERE id=?');
    if (ids.length)
      this.transaction(() => {
        for (const id of ids) q.run(id);
      });
  }
  jobs() {
    const saved = this.prepare(
      'SELECT id,payload,status,result,at AS createdAt FROM jobs ORDER BY at DESC LIMIT 30',
    )
      .all()
      .map((row) => this.readJob(row))
      .filter((job) => !this.unsavedJobs.has(job.id));
    return [...saved, ...this.unsavedJobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 30);
  }

  close() {
    this.statements.clear();
    this.db.close();
  }
}

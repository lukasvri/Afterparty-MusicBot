import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { UserError } from './types.ts';
export function canManageGuild(g: { owner?: boolean; permissions?: string }) {
  try {
    return g.owner === true || (BigInt(g.permissions ?? '0') & 40n) !== 0n;
  } catch {
    return false;
  }
}
type Grant = { access: string; expiresAt: number; user: { id: string; name: string } };
export class DiscordOAuth {
  private key: Buffer;
  readonly clientId: string;
  readonly secret: string;
  readonly origin: string;
  readonly request: typeof fetch;
  constructor(
    privateKey: string,
    clientId: string,
    secret: string,
    origin: string,
    request: typeof fetch = fetch,
  ) {
    this.clientId = clientId;
    this.secret = secret;
    this.origin = origin;
    this.request = request;
    this.key = createHash('sha256')
      .update('discord-oauth:' + privateKey)
      .digest();
  }
  seal(value: Grant) {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from('gutta-krutt-oauth-v1'));
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
  }
  open(token: unknown): Grant {
    try {
      if (typeof token !== 'string' || token.length > 4096) throw Error();
      const raw = Buffer.from(token, 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
      cipher.setAAD(Buffer.from('gutta-krutt-oauth-v1'));
      cipher.setAuthTag(raw.subarray(12, 28));
      const value = JSON.parse(
        Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString(),
      );
      if (value.expiresAt <= Date.now() || !value.access || !/^\d{14,22}$/.test(value.user?.id))
        throw Error();
      return value;
    } catch {
      throw new UserError('Your Discord sign-in has expired. Sign in again.', 401);
    }
  }
  async exchange(code: unknown) {
    if (!this.secret || typeof code !== 'string' || code.length > 2048)
      throw new UserError('Discord sign-in is not configured.', 503);
    const r = await this.request('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.secret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.origin + '/api/auth/discord/callback',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new UserError('Could not complete Discord sign-in.', 401);
    const t = (await r.json()) as { access_token: string; expires_in: number };
    const user = await this.user(t.access_token);
    const grant = {
      access: t.access_token,
      expiresAt: Date.now() + Math.min(t.expires_in, 28800) * 1000,
      user,
    };
    return { tokenCipher: this.seal(grant), expiresAt: grant.expiresAt, user };
  }
  async user(access: string) {
    const r = await this.request('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: 'Bearer ' + access },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new UserError('Sign in with Discord again.', 401);
    const u = (await r.json()) as { id: string; global_name?: string | null; username: string };
    return { id: u.id, name: u.global_name ?? u.username };
  }
  async guilds(token: unknown) {
    const grant = this.open(token);
    const r = await this.request('https://discord.com/api/v10/users/@me/guilds?limit=200', {
      headers: { Authorization: 'Bearer ' + grant.access },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new UserError('Could not verify Discord access. Sign in again.', 401);
    const all = (await r.json()) as {
      id: string;
      name: string;
      icon?: string | null;
      owner?: boolean;
      permissions?: string;
    }[];
    return {
      user: grant.user,
      guilds: all
        .filter(canManageGuild)
        .map((g) => ({ id: g.id, name: g.name, icon: g.icon ?? null })),
    };
  }
  async member(token: unknown, guildId: string, signal?: AbortSignal) {
    const grant = this.open(token),
      bounded = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000);
    bounded.throwIfAborted();
    const response = await this.request('https://discord.com/api/v10/users/@me/guilds?limit=200', {
      headers: { Authorization: 'Bearer ' + grant.access },
      signal: bounded,
    });
    bounded.throwIfAborted();
    if (!response.ok) throw new UserError('Could not verify Discord membership.', 401);
    const guilds = (await response.json()) as {
      id: string;
      owner?: boolean;
      permissions?: string;
    }[];
    bounded.throwIfAborted();
    this.open(token);
    const guild = guilds.find((value) => value.id === guildId);
    if (!guild) throw new UserError('You are not a member of this server.', 403);
    return { user: grant.user, canManage: canManageGuild(guild) };
  }
  async require(token: unknown, guildId: string) {
    const access = await this.guilds(token);
    if (!access.guilds.some((g) => g.id === guildId))
      throw new UserError('You do not have administrator access to this server.', 403);
    return access.user;
  }
}

import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
const equalSecret = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
import { UserError } from './types.ts';
export function verifyTicket(ticket: unknown, key: string) {
  if (typeof ticket !== 'string' || ticket.length > 8192)
    throw new UserError('Invalid command.', 403);
  const [encoded, signature, ...extra] = ticket.split('.');
  const expected = createHmac('sha256', key)
    .update(encoded ?? '')
    .digest('base64url');
  if (extra.length || !signature || !equalSecret(signature, expected))
    throw new UserError('Access denied.', 403);
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  } catch {
    throw new UserError('Invalid command.', 403);
  }
  if (
    value.aud !== 'gutta-krutt-core' ||
    !Number.isFinite(value.exp) ||
    Number(value.exp) < Date.now() ||
    Number(value.exp) > Date.now() + 60000 ||
    typeof value.id !== 'string' ||
    !/^(?:public:)?[a-f0-9-]{36}$/.test(value.id) ||
    !['public', 'admin'].includes(String(value.scope))
  )
    throw new UserError('The command has expired or is invalid.', 403);
  return value;
}

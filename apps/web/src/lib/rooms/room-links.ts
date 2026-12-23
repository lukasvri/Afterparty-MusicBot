/** Public invitations never carry host grants, private fragments or viewing preferences. */
export function publicRoomLink(origin: string, code: string) {
  const link = new URL('/', new URL(origin).origin);
  link.searchParams.set('room', code);
  return link.href;
}

/** For the code on a TV: the same public room without a video, until the guest asks for it. */
export function remoteRoomLink(origin: string, code: string) {
  const link = new URL(publicRoomLink(origin, code));
  link.searchParams.set('remote', '1');
  return link.href;
}

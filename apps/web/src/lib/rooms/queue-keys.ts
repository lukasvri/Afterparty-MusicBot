import type { Video } from '../../../../../lib/types.ts';

/** A name for each row that does not depend on its place, so a row survives the song before it. */
export function queueKeys(queue: readonly Pick<Video, 'id' | 'entryId'>[]): string[] {
  const used = new Set<string>();
  return queue.map((video) => {
    const name = video.entryId ?? video.id;
    let key = name;
    // Rooms from before entries had names can hold the same song twice.
    for (let copy = 2; used.has(key); copy++) key = `${name}:${copy}`;
    used.add(key);
    return key;
  });
}

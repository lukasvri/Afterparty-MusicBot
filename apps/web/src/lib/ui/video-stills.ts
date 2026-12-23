/**
 * The pictures YouTube keeps of a video: its cover, and one from each quarter of the way.
 * Only a cover that already comes from YouTube is asked for more.
 */
export function videoStills(video: { image: string; duration: number; live?: boolean }): string[] {
  const id = /^https:\/\/i\.ytimg\.com\/vi\/([\w-]{11})\//.exec(video.image)?.[1];
  if (!id || video.live || !(video.duration > 0)) return [video.image];
  return [video.image, ...[1, 2, 3].map((part) => `https://i.ytimg.com/vi/${id}/mq${part}.jpg`)];
}

/** Which two pictures the song is between, and how far it is from the first to the second. */
export function betweenStills(share: number, count: number): { from: number; mix: number } {
  if (count < 2 || !(share > 0)) return { from: 0, mix: 0 };
  const at = Math.min(Math.min(share, 1) * count, count - 1);
  const from = Math.min(Math.floor(at), count - 2);
  return { from, mix: at - from };
}

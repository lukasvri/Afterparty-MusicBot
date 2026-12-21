import type { Video } from '../../../../../lib/types.ts';

/** Total length of the upcoming songs, rounded the way a person would say it. */
export function queueTime(songs: readonly Pick<Video, 'duration' | 'live'>[]): string {
  const known = songs.filter((song) => !song.live && song.duration > 0);
  if (!known.length) return '';
  const seconds = known.reduce((total, song) => total + song.duration, 0);
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  const parts = [hours ? `${hours} h` : '', minutes % 60 ? `${minutes % 60} min` : ''];
  // A live set has no end to add, so the total is only what is known.
  if (known.length < songs.length) parts.push('+');
  return parts.filter(Boolean).join(' ');
}

/** How much of a song has played, from 0 to 1. */
export function playbackShare(position: number, duration: number): number {
  const share = position / duration;
  return duration > 0 && share > 0 ? Math.min(1, share) : 0;
}

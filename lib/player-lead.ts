/** How late a video player starts after each kind of command, in seconds. */
export type LeadKind = 'load' | 'seek' | 'far' | 'play';
export const PLAYER_LEAD_KEY = 'afterparty-player-lead-v1';
/** A seek beyond this many seconds usually leaves what the player has buffered. */
const FAR_SECONDS = 10;
const MAX_LEAD = 5;

/**
 * Every start and seek is heard late, and how late depends on the device. The player
 * therefore aims ahead of the shared clock by what earlier starts on this device needed.
 */
export function createPlayerLead(saved: string | null = null) {
  const lead: Record<LeadKind, number> = { load: 0.5, seek: 0.25, far: 0.5, play: 0.1 };
  const measured = new Set<LeadKind>();
  try {
    const value: unknown = JSON.parse(saved ?? '{}');
    for (const kind of Object.keys(lead) as LeadKind[]) {
      const seconds = (value as Partial<Record<LeadKind, unknown>> | null)?.[kind];
      if (typeof seconds !== 'number' || !(seconds >= 0 && seconds <= MAX_LEAD)) continue;
      lead[kind] = seconds;
      measured.add(kind);
    }
  } catch {
    /* A damaged value only means that this device is measured again. */
  }
  return {
    seconds: (kind: LeadKind) => lead[kind],
    /** Whether this device has measured itself, or only has the usual value. */
    knows: (kind: LeadKind) => measured.has(kind),
    seekKind: (distance: number): LeadKind => (Math.abs(distance) > FAR_SECONDS ? 'far' : 'seek'),
    /** `ahead` is how far the video was ahead of the shared clock once it played. */
    learn(kind: LeadKind, ahead: number) {
      // Several seconds are an advertisement or a stall, not the speed of the device.
      if (!Number.isFinite(ahead) || Math.abs(ahead) > MAX_LEAD) return;
      const next = lead[kind] - ahead * (measured.has(kind) ? 0.5 : 1);
      lead[kind] = Math.round(Math.max(0, Math.min(MAX_LEAD, next)) * 1000) / 1000;
      measured.add(kind);
    },
    toString: () =>
      JSON.stringify(Object.fromEntries([...measured].map((kind) => [kind, lead[kind]]))),
  };
}

/** Beyond this, one more seek is better than bending the speed for a long time. */
export const MAX_TRIM_SECONDS = 0.3;
/**
 * Closes the last bit right after a start or seek, when the music was interrupted
 * anyway: at most 1.2 seconds a quarter faster or slower. Never during steady listening.
 */
export function trimAfterStart(ahead: number): { rate: number; ms: number } | null {
  const size = Math.abs(ahead);
  if (!Number.isFinite(ahead) || size < 0.04 || size > MAX_TRIM_SECONDS) return null;
  return { rate: ahead > 0 ? 0.75 : 1.25, ms: Math.round((size / 0.25) * 1000) };
}

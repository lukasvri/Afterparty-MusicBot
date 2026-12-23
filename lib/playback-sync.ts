import {elapsedPlayingMs,roomSeekPosition} from '../services/core/src/protocol.ts';
import type {Room} from './types.ts';
export function compensateDelivery(room:Room,roundTripMs:number,sampleAgeMs?:number):Room {
 // A known same-epoch sample age also accounts for a held response beyond the RTT cap.
 const transit=sampleAgeMs!==undefined&&Number.isFinite(sampleAgeMs)?Math.max(0,sampleAgeMs):Number.isFinite(roundTripMs)?Math.min(1500,Math.max(0,roundTripMs/2)):0;
 return {...room,position:room.position+(room.playing&&!room.buffering?elapsedPlayingMs(room.serverTime,room.startsAt,transit)/1000:0),syncSampledAt:room.syncSampledAt??room.serverTime,serverTime:room.serverTime+transit,...(room.syncValidForMs!==undefined?{syncValidForMs:Math.max(0,room.syncValidForMs-transit)}:{})};
}
export function playbackTarget(room:Room,receivedAt:number,now:number,offset=0){
 const age=Math.max(0,now-receivedAt);
 const tracked=room.mode==='discord'||room.syncSource==='live';
 const stale=tracked&&age>=(room.syncValidForMs??12000);
 const playing=room.playing&&!stale&&(!room.startsAt||room.serverTime+age>=room.startsAt);
 const advance=room.playing&&!room.buffering?elapsedPlayingMs(room.serverTime,room.startsAt,Math.min(age,tracked?(room.syncValidForMs??12000):age))/1000:0;
 const position=calibratedPlaybackPosition(room,room.position+advance,offset);
 // The shared start lies a moment ahead, so that a slow player can begin loading in time.
 const startsIn=room.playing&&!stale&&room.startsAt?Math.max(0,room.startsAt-room.serverTime-age):0;
 return {position,playing,stale,startsIn};
}
export const SYNC_OFFSET_KEY='afterparty-sync-offset';
export const SYNC_MODE_KEY='afterparty-sync-mode-v1';
export const MAX_SYNC_OFFSET_SECONDS=5;
export function readSyncOffset(saved:string|null){
 const value=Number(saved??0);
 return Number.isFinite(value)?Math.max(-MAX_SYNC_OFFSET_SECONDS,Math.min(MAX_SYNC_OFFSET_SECONDS,value)):0;
}
/** Local video calibration never alters shared room clocks or own-room playback. */
export function calibratedPlaybackPosition(room:Pick<Room,'current'|'mode'>,position:number,offset=0){
 const raw=position+(room.mode==='discord'?offset:0);
 return Math.max(0,room.current&&!room.current.live?Math.min(Math.max(0,room.current.duration-.1),raw):raw);
}
/** Convert a local scrub to an achievable shared target before confirmation. */
export function sharedSeekPosition(room:Pick<Room,'current'|'mode'>,position:number,offset=0){
 const shared=calibratedPlaybackPosition(room,position,-offset);
 return room.mode==='discord'||!room.current?shared:roomSeekPosition(shared,room.current.duration);
}
export type SyncMode='stable'|'precise';
// Concerts are watched together, so the shared clock wins over buffer comfort by default.
export const DEFAULT_SYNC_MODE:SyncMode='precise';
export function readSyncMode(saved:string|null):SyncMode{return saved==='stable'?'stable':DEFAULT_SYNC_MODE;}
export function syncRecoveryMs(mode:SyncMode){return mode==='precise'?2000:4000;}
export function roomPollMs(hidden:boolean){return hidden?4000:1000;}
export function shouldCorrect(position:number,current:number,now:number,lastCorrection:number,force=false,mode:SyncMode=DEFAULT_SYNC_MODE){
 const interval=mode==='precise'?3000:6000;
 const tolerance=mode==='precise'?.35:1.5;
 return Number.isFinite(current)&&(force||now-lastCorrection>=interval)&&Math.abs(position-current)>(force ? .15 : tolerance);
}
/** One delayed iframe reading must not discard a healthy video buffer.
 * Manual transport stays immediate; smaller automatic drift must persist.
 * A player that keeps returning to the same lag after each seek (a slow device or
 * an advertisement) is corrected less and less often instead of every few seconds. */
export function createPlaybackCorrection() {
  let candidate: {direction: number; since: number; last: number; mode: SyncMode} | null = null;
  let repeated: {drift: number; streak: number} | null = null;
  // Staying in time shows that the last correction worked, so the next lag is a new one.
  let inTime: {since: number; last: number} | null = null;
  const settle = () => { candidate = null; };
  return {
    /** Retire transient drift evidence, for example while the player buffers after a seek. */
    reset() { candidate = null; },
    /** Also forget the repeated-lag backoff: a new source or an explicit user seek. */
    forget() { candidate = null; repeated = null; },
    /** Report every reading of a playing video, also when nothing may be corrected. */
    observe(drift: number, now: number, mode: SyncMode = DEFAULT_SYNC_MODE) {
      if (!(Math.abs(drift) <= (mode === 'precise' ? .35 : 1.5))) { inTime = null; return; }
      if (!inTime || now < inTime.last || now - inTime.last > 5000) inTime = {since: now, last: now};
      inTime.last = now;
      if (now - inTime.since >= 10000) repeated = null;
    },
    shouldCorrect(position: number, current: number, now: number, lastCorrection: number, force = false, mode: SyncMode = DEFAULT_SYNC_MODE) {
      if (!Number.isFinite(position) || !Number.isFinite(now) ||
          !shouldCorrect(position, current, now, lastCorrection, force, mode)) {
        settle();
        return false;
      }
      const drift = position - current;
      if (force) {
        candidate = null;
        repeated = null;
        return true;
      }
      const direction = Math.sign(drift);
      const same = repeated !== null && Math.sign(repeated.drift) === direction &&
        Math.abs(repeated.drift - drift) < Math.max(.5, Math.abs(repeated.drift) * .35);
      if (same && now - lastCorrection < Math.min(300000, 3000 * 2 ** repeated!.streak)) return false;
      if (Math.abs(drift) >= (mode === 'precise' ? 2.5 : 4)) {
        candidate = null;
        repeated = {drift, streak: same ? repeated!.streak + 1 : 0};
        return true;
      }
      if (!candidate || candidate.direction !== direction || candidate.mode !== mode ||
          now < candidate.last || now - candidate.last > 1000) {
        candidate = {direction, since: now, last: now, mode};
      } else {
        candidate.last = now;
      }
      if (now - candidate.since < (mode === 'precise' ? 750 : 1500)) return false;
      repeated = {drift, streak: same ? repeated!.streak + 1 : 0};
      settle();
      return true;
    },
  };
}

/** Decides whether a video that fell behind may jump to the shared position.
 * A jump inside what is already loaded costs nothing. A longer one throws the
 * loaded video away, which on a heavy picture (1440p, 4K) or a slow line means a
 * new stop, a new lag and a new jump. So it waits for the video to load first,
 * and each jump that had to be made anyway makes the next one wait longer. */
export function createCatchUp() {
  // Longer lags are a sleeping device or a long advertisement, not a slow picture.
  const longest = 15, margin = 1;
  let since: number | null = null;
  let costly = 0;
  let inTime: number | null = null;
  const loaded = (lag: number, buffered: number) => !Number.isFinite(buffered) || lag + margin <= buffered;
  return {
    /** A new song, a move in the room or the listener's own wish starts afresh. */
    forget() { since = null; costly = 0; inTime = null; },
    /** The video stopped to load. What it loads now is worth playing, so the wait starts afresh. */
    stalled() { since = null; },
    /** `lag` is how far the video is behind the room, and `buffered` how far it can jump
     * within what is loaded, both in seconds. A lag within `tolerance` is none. */
    holds(lag: number, buffered: number, now: number, tolerance = .35) {
      if (!(lag > tolerance)) {
        since = null;
        inTime ??= now;
        if (now - inTime >= 60000) costly = 0;
        return false;
      }
      inTime = null;
      if (loaded(lag, buffered)) { since = null; return false; }
      if (lag > longest) return false;
      since ??= now;
      return now - since < Math.min(300000, 10000 * 3 ** costly);
    },
    /** Report the jump that was made. One over a long lag says nothing about the line. */
    jumped(lag: number, buffered: number) {
      since = null;
      if (lag > 0 && lag <= longest && !loaded(lag, buffered)) costly++;
    },
  };
}

export const MAX_NUDGE_SECONDS=1;
/** A muted video can change speed unheard, and that closes a small lag to within
 * a few hundredths of a second. A seek stops to buffer and lands less exactly.
 * The lag must last a second first; one that keeps returning is tried less often. */
export function createSilentNudge() {
  const step = .25;
  let candidate: {direction: number; since: number; last: number} | null = null;
  let previous: {direction: number; at: number; streak: number} | null = null;
  return {
    reset() { candidate = null; },
    forget() { candidate = null; previous = null; },
    /** `drift` is how far the video is behind the shared clock, in seconds. */
    plan(drift: number, now: number): {rate: number; ms: number} | null {
      const size = Math.abs(drift), direction = Math.sign(drift);
      if (!Number.isFinite(drift) || size < .12 || size > MAX_NUDGE_SECONDS) {
        candidate = null;
        return null;
      }
      if (!candidate || candidate.direction !== direction || now - candidate.last > 1100) {
        candidate = {direction, since: now, last: now};
        return null;
      }
      candidate.last = now;
      if (now - candidate.since < 1000) return null;
      const again = previous?.direction === direction && now - previous.at < 120000;
      if (again && now - previous!.at < Math.min(60000, 5000 * 2 ** previous!.streak)) return null;
      previous = {direction, at: now, streak: again ? previous!.streak + 1 : 0};
      candidate = null;
      return {rate: 1 + direction * step, ms: Math.round(size / step * 1000)};
    },
  };
}

export function canCorrectPlayback(state:number,playing:boolean,now:number,settleUntil:number,force=false){
 // Seeking during buffering or immediately after recovery discards useful buffered data.
 // An unconfirmed provider/media-key pause must not be sought back into playback.
 return state!==3&&(!playing||state===1||force)&&(force||!playing||now>=settleUntil);
}
/** Reject delayed polls/commands after a newer snapshot of the same timeline. */
export function isOlderSnapshot(previous:Room|null, next:Room){
 return Boolean(previous && previous.code===next.code && previous.syncSource===next.syncSource && previous.syncEpoch===next.syncEpoch &&
  (previous.version>next.version || (previous.version===next.version && (previous.syncSampledAt??previous.serverTime)>(next.syncSampledAt??next.serverTime))));
}
export function isDuplicateSnapshot(previous:Room|null,next:Room){
 return Boolean(previous && previous.code===next.code && previous.syncSource===next.syncSource && previous.syncEpoch===next.syncEpoch && previous.version===next.version &&
  (previous.syncSampledAt??previous.serverTime)===(next.syncSampledAt??next.serverTime));
}

/** Polls may update permissions/presence without replacing a newer live clock. */
export function roomPollUpdate(previous:Room|null,next:Room,liveFresh:boolean):{snapshot:Room;timeline:boolean}{
 const sameRoom=previous?.code===next.code;
 const keepTimeline=sameRoom && (isOlderSnapshot(previous,next) || isDuplicateSnapshot(previous,next) ||
  (liveFresh && previous.syncSource==='live' && (next.syncSource!=='live' || next.syncEpoch!==previous.syncEpoch)));
 if(!keepTimeline || !previous)return {snapshot:next,timeline:true};
 return {snapshot:{...previous,viewers:next.viewers,isHost:next.isHost,isOwner:next.isOwner??previous.isOwner,isPublic:next.isPublic??previous.isPublic},timeline:false};
}

export function transportChanged(previous:Room|null,next:Room){
 if(previous?.buffering || next.buffering) return Boolean(previous && previous.playing!==next.playing);
 if(!previous || previous.code!==next.code || previous.current?.id!==next.current?.id || next.version<=previous.version)return false;
 const predicted=previous.position+(previous.playing?elapsedPlayingMs(previous.serverTime,previous.startsAt,Math.max(0,next.serverTime-previous.serverTime))/1000:0);
 return previous.playing!==next.playing || Math.abs(next.position-predicted)>.5;
}

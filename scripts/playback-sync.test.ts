import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCatchUp,createSilentNudge,sharedSeekPosition,createPlaybackCorrection,canCorrectPlayback,isDuplicateSnapshot,isOlderSnapshot,roomPollUpdate,transportChanged,compensateDelivery,playbackTarget,calibratedPlaybackPosition,readSyncOffset,shouldCorrect,readSyncMode,syncRecoveryMs,roomPollMs} from '../lib/playback-sync.ts';
import {acceptsLiveState,DISCORD_LIVE_LEASE_MS,liveRoom,readLiveState,type LiveState} from '../lib/live-room.ts';
import type {Room} from '../lib/types.ts';
const room: Room={version:1,viewers:1,isHost:true,expiresAt:999999,code:'DISCORD1',mode:'discord',name:'Discord',current:{id:'abcdefghijk',title:'Test',artist:'Test',image:'',embeddable:true,duration:200,live:false},queue:[],playing:true,position:50,serverTime:100000,syncValidForMs:10000};
test('accounts for return transit and local monotonic time without trusting browser clock',()=>{const next=compensateDelivery(room,400);assert.equal(next.position,50.2);assert.equal(next.syncValidForMs,9800);assert.equal(playbackTarget(next,1000,3000).position,52.2);});
test('paused snapshots never advance even after transport delay',()=>{const next=compensateDelivery({...room,playing:false},500);assert.equal(playbackTarget(next,1000,6000).position,50);assert.equal(playbackTarget(next,1000,6000).playing,false);});
test('stale bot state freezes the video instead of inventing minutes of playback',()=>{const target=playbackTarget(room,1000,40000);assert.equal(target.position,60);assert.equal(target.playing,false);assert.equal(target.stale,true);});
test('normal rooms keep advancing and positions stay within the video',()=>{assert.equal(playbackTarget({...room,mode:undefined},1000,210000).position,199.9);});
test('local offset affects only Discord video and clamps below zero',()=>{assert.equal(playbackTarget(room,1000,1000,-1.3).position,48.7);assert.equal(playbackTarget({...room,mode:undefined},1000,1000,-1.3).position,50);assert.equal(playbackTarget({...room,position:1},1000,1000,-5).position,0);});
test('saved local calibration retains finite values, bounds and legacy defaults',()=>{
 for(const [saved,expected] of [[null,0],['',0],['1.2',1.2],['-2.5',-2.5],['20',5],['-20',-5],['Infinity',0],['invalid',0]] as const)assert.equal(readSyncOffset(saved),expected);
 const original=structuredClone(room);
 assert.equal(calibratedPlaybackPosition(room,50,1.2),51.2);
 assert.equal(calibratedPlaybackPosition({...room,mode:undefined},50,5),50);
 assert.equal(calibratedPlaybackPosition(room,1,-5),0);
 assert.equal(calibratedPlaybackPosition(room,199,5),199.9);
 assert.deepEqual(room,original,'local calibration never updates the shared snapshot');
});
test('stable mode tolerates jitter and spaces automatic corrections',()=>{const correct=(a: number,b: number,c: number,d: number)=>shouldCorrect(a,b,c,d,false,'stable');assert.equal(correct(50,49.7,9000,0),false);assert.equal(correct(50,48.6,9000,0),false);assert.equal(correct(50,48,5000,0),false);assert.equal(correct(50,48,6000,0),true);});
test('precise mode remains available without changing manual correction',()=>{assert.equal(shouldCorrect(50,49,3000,0,false,'precise'),true);assert.equal(shouldCorrect(50,49,2999,0,false,'precise'),false);assert.equal(shouldCorrect(50,49.7,200,0,true),true);assert.equal(shouldCorrect(50,NaN,200,0,true),false);});
test('buffering never triggers seeks, including manual synchronization',()=>{assert.equal(canCorrectPlayback(3,true,10000,0),false);assert.equal(canCorrectPlayback(3,true,10000,0,true),false);});
test('automatic sync leaves a paused, cued or ended provider alone while a local pause is confirmed',()=>{
 for(const state of [-1,0,2,5])assert.equal(canCorrectPlayback(state,true,10000,0),false);
 assert.equal(canCorrectPlayback(1,true,10000,0),true);
 assert.equal(canCorrectPlayback(2,false,10000,0),true,'shared paused alignment remains inaudible');
 assert.equal(canCorrectPlayback(2,true,10000,0,true),true,'explicit synchronization is still available');
});
test('recovery gets a settling period but host pause and manual sync are immediate',()=>{assert.equal(canCorrectPlayback(1,true,1000,5000),false);assert.equal(canCorrectPlayback(1,true,5000,5000),true);assert.equal(canCorrectPlayback(2,false,1000,5000),true);assert.equal(canCorrectPlayback(1,true,1000,5000,true),true);});

test('precise sync is the default while an explicit stable choice is retained',()=>{assert.equal(readSyncMode(null),'precise');assert.equal(readSyncMode('invalid'),'precise');assert.equal(readSyncMode('precise'),'precise');assert.equal(readSyncMode('stable'),'stable');assert.equal(shouldCorrect(50,49,3000,0),true);assert.equal(shouldCorrect(50,49,3000,0,false,'stable'),false);assert.equal(shouldCorrect(50,49,3000,0,false,'precise'),true);});
test('precise recovery is quicker without eliminating the buffering guard',()=>{assert.equal(syncRecoveryMs('precise'),2000);assert.equal(syncRecoveryMs('stable'),4000);assert.equal(canCorrectPlayback(1,true,1000,syncRecoveryMs('precise')),false);assert.equal(canCorrectPlayback(3,true,2000,syncRecoveryMs('precise')),false);});

test('a fixed subsecond iframe lag is corrected less and less often',()=>{
 const stable=createPlaybackCorrection(),precise=createPlaybackCorrection();
 let stableAt=-Infinity,preciseAt=-Infinity,stableSeeks=0,preciseSeeks=0;
 for(let now=0;now<=60000;now+=250){
  const target=50+now/1000,current=target-.8;
  if(stable.shouldCorrect(target,current,now,stableAt,false,'stable')){stableSeeks++;stableAt=now;}
  if(precise.shouldCorrect(target,current,now,preciseAt)){preciseSeeks++;preciseAt=now;}
 }
 assert.equal(stableSeeks,0,'normal subsecond iframe lag does not repeatedly discard the buffer in stable mode');
 assert(preciseSeeks>=2&&preciseSeeks<=5,`precise mode backs off a lag that every seek leaves behind (${preciseSeeks})`);
 assert.equal(precise.shouldCorrect(100,98.4,62500,preciseAt),false,'a new small drift still has to persist');
 assert.equal(precise.shouldCorrect(100,98.4,63300,preciseAt),true,'a different drift is corrected without waiting for the backoff');
 assert.equal(precise.shouldCorrect(100,90,70000,preciseAt),true,'large drift still receives immediate correction');
 assert.equal(precise.shouldCorrect(100,99.7,70000,preciseAt,true),true,'explicit sync remains immediate');
});
test('visible rooms update every second and hidden rooms conserve requests',()=>{assert.equal(roomPollMs(false),1000);assert.equal(roomPollMs(true),4000);});

test('same-revision delayed snapshots cannot rewind a running timeline',()=>{
 const a: Room={...room,version:4,syncEpoch:'test',syncSource:'live'};
 assert.equal(isOlderSnapshot(a,{...a,serverTime:a.serverTime-500,position:49.5}),true);
 assert.equal(isOlderSnapshot(a,{...a,version:3,serverTime:a.serverTime+500}),true);
 assert.equal(isOlderSnapshot(a,{...a,version:5,position:10}),false);
 assert.equal(isOlderSnapshot(a,{...a,syncEpoch:'restart',version:1}),false);
});
test('explicit room seeks apply immediately but metadata changes do not',()=>{
 const a={...room,version:4};
 assert.equal(transportChanged(a,{...a,version:5,serverTime:101000,position:51}),false);
 assert.equal(transportChanged(a,{...a,version:5,serverTime:101000,position:80}),true);
 assert.equal(transportChanged(a,{...a,version:5,playing:false}),true);
});
test('subsecond iframe reporting jitter does not cause a hard seek',()=>{
 for(const jitter of [-.3,-.2,0,.2,.3]) assert.equal(shouldCorrect(50,50+jitter,9000,0,false,'precise'),false);
 assert.equal(shouldCorrect(50,49,9000,0,false,'precise'),true);
});

test('buffering freezes the authoritative position without turning it into a pause',()=>{
 const buffered: Room={...room,buffering:true,position:20,serverTime:1000,syncValidForMs:7000};
 const target=playbackTarget(buffered,1000,2000);assert.equal(target.position,20);assert.equal(target.playing,true);
 assert.equal(playbackTarget({...buffered,playing:false},1000,2000).playing,false);
});

test('network jitter cannot reorder source snapshots after presentation-time compensation',()=>{
 const source={...room,syncSource:'live' as const,syncEpoch:'core'};
 const slow=compensateDelivery(source,2000);
 const fast=compensateDelivery({...source,serverTime:source.serverTime+200,position:source.position+.2},20);
 assert(slow.serverTime>fast.serverTime);
 assert.equal(isOlderSnapshot(slow,fast),false);
 assert.equal(isOlderSnapshot(fast,slow),true);
 assert.equal(slow.syncSampledAt,source.serverTime);
 assert.equal(source.position,50);
});

test('a delayed fallback poll preserves live playback while updating authority and presence',()=>{
 const current={...room,version:8,position:90,syncSource:'live' as const,syncEpoch:'core'};
 const delayed={...room,version:9,syncSource:'bridge' as const,syncEpoch:'bridge',viewers:4,isHost:false,isPublic:true};
 const update=roomPollUpdate(current,delayed,true);
 assert.equal(update.timeline,false);
 assert.equal(update.snapshot.position,90);
 assert.equal(update.snapshot.version,8);
 assert.equal(update.snapshot.serverTime,current.serverTime);
 assert.equal(update.snapshot.syncValidForMs,current.syncValidForMs);
 assert.equal(update.snapshot.viewers,4);
 assert.equal(update.snapshot.isHost,false);
 assert.equal(update.snapshot.isPublic,true);
 assert.equal(roomPollUpdate(current,delayed,false).timeline,true);
});

test('duplicate samples cannot renew a lease through a poll or transit re-estimate',()=>{
 const source={...room,syncSource:'live' as const,syncEpoch:'core'};
 const original=compensateDelivery(source,200);
 const duplicate=compensateDelivery(source,1000);
 assert.equal(isDuplicateSnapshot(original,duplicate),true);
 const update=roomPollUpdate(original,duplicate,false);
 assert.equal(update.timeline,false);
 assert.equal(update.snapshot.position,original.position);
 assert.equal(update.snapshot.serverTime,original.serverTime);
 assert.equal(update.snapshot.syncValidForMs,original.syncValidForMs);
});

test('a live stream restart accepts new epoch revisions while late old-epoch polls wait for fallback',()=>{
 const old={...room,syncSource:'live' as const,syncEpoch:'old',version:50};
 const restarted={...old,syncEpoch:'new',version:1,serverTime:1};
 assert.equal(isOlderSnapshot(old,restarted),false);
 assert.equal(roomPollUpdate(restarted,old,true).timeline,false);
 assert.equal(roomPollUpdate(restarted,old,false).timeline,true);
});

const live:LiveState={engine:'gutta-krutt-core',epoch:'test-core',sequence:5,serverTime:100000,buffering:false,playbackKey:'core:test',guildId:'111111111111111111',roomCode:'DISCORD1',ready:true,connected:true,playing:true,position:50,volume:60,current:room.current,queue:[],queueRevision:'test-revision',lastSeen:100000,online:true};

test('Discord delivery age advances position and reference time together without mutating its raw sample',()=>{
 const delivered=liveRoom(live,2000);
 assert.equal(delivered.position,52);
 assert.equal(delivered.serverTime,102000);
 assert.equal(delivered.syncSampledAt,100000);
 assert.equal(delivered.syncValidForMs,5000);
 assert.equal(live.position,50);
 assert.equal(live.serverTime,100000);
 const next=liveRoom({...live,sequence:6,serverTime:103000,position:53},200);
 assert.equal(transportChanged(delivered,next),false);
 assert.equal(playbackTarget(delivered,1000,6000).stale,true);
 const expired=liveRoom(live,9000);
 assert.equal(expired.syncValidForMs,0);
 assert.equal(playbackTarget(expired,1000,1000).stale,true);
 assert.equal(expired.position,50+DISCORD_LIVE_LEASE_MS/1000);
 assert.equal(liveRoom({...live,buffering:true},2000).position,50);
});

test('Discord frame ordering uses revisions and scope and rejects duplicate heartbeats',()=>{
 assert.equal(acceptsLiveState(live,{...live,sequence:4,serverTime:101000},live.guildId),false);
 assert.equal(acceptsLiveState(live,{...live,serverTime:99000},live.guildId),false);
 assert.equal(acceptsLiveState(live,live,live.guildId),false);
 assert.equal(acceptsLiveState(live,{...live,serverTime:101000},live.guildId),true);
 assert.equal(acceptsLiveState(live,{...live,sequence:6,position:5},live.guildId),true);
 assert.equal(acceptsLiveState(live,{...live,epoch:'restart',sequence:0,serverTime:1},live.guildId),true);
 assert.equal(acceptsLiveState(null,live,'222222222222222222'),false);
 assert.equal(acceptsLiveState(live,{...live,guildId:undefined},live.guildId),false);
});

test('Discord live boundary rejects invalid buffering, timestamps, identities and media',()=>{
 assert.equal(readLiveState(live),live);
 for(const value of [{...live,buffering:undefined},{...live,serverTime:NaN},{...live,sequence:Number.MAX_SAFE_INTEGER+1},{...live,epoch:''},{...live,guildId:'another-server'},{...live,roomCode:'../other'},{...live,current:undefined},{...live,current:{...live.current,live:undefined}}]){
  assert.equal(readLiveState(value),null);
 }
});

test('scheduled starts remain stationary during transit before the agreed time',()=>{
 const scheduled=compensateDelivery({...room,serverTime:1000,startsAt:2500},1000);
 assert.equal(scheduled.position,50);
 assert.equal(playbackTarget(scheduled,1000,1500).position,50);
 assert.equal(playbackTarget(scheduled,1000,1500).playing,false);
 assert.equal(playbackTarget(scheduled,1000,2500).position,50.5);
});


test('isolated and alternating iframe jitter does not cause automatic hard seeks',()=>{
 const correction=createPlaybackCorrection();
 let previous=-Infinity,oldPrevious=-Infinity,filtered=0,old=0;
 for(let now=0;now<=30000;now+=250){
  const target=10+now/1000,drift=now%3000===0?.8:0;
  if(shouldCorrect(target,target-drift,now,oldPrevious,false,'precise')){old++;oldPrevious=now;}
  if(correction.shouldCorrect(target,target-drift,now,previous,false,'precise')){filtered++;previous=now;}
 }
 assert.equal(old,11,'single stale readings repeatedly interrupt the old policy');
 assert.equal(filtered,0,'healthy readings between spikes retain the player buffer');
 for(let now=0;now<5000;now+=250)
  assert.equal(correction.shouldCorrect(50,now%500===0?49.2:50.8,now,-Infinity),false);
});
test('persistent drift aligns after a bounded observation window in both modes',()=>{
 for(const [mode,drift,window] of [['precise',.8,750],['stable',2,1500]] as const){
  const correction=createPlaybackCorrection();
  for(let now=0;now<window;now+=250)assert.equal(correction.shouldCorrect(50,50-drift,now,-Infinity,false,mode),false);
  assert.equal(correction.shouldCorrect(50,50-drift,window,-Infinity,false,mode),true);
 }
});
test('manual alignment and large desynchronization keep their fast path',()=>{
 const correction=createPlaybackCorrection();
 assert.equal(correction.shouldCorrect(50,49.7,1,0,true),true);
 assert.equal(correction.shouldCorrect(50,47,3000,0,false,'precise'),true);
 assert.equal(correction.shouldCorrect(50,45,6000,0,false,'stable'),true);
 assert.equal(correction.shouldCorrect(50,47,2999,0),false,'automatic cooldown remains enforced');
});
test('stale samples, invalid readings, source resets and preference changes retire drift evidence',()=>{
 const correction=createPlaybackCorrection();
 assert.equal(correction.shouldCorrect(50,49,0,-Infinity),false);
 assert.equal(correction.shouldCorrect(50,49,1500,-Infinity),false,'a background gap starts a fresh window');
 assert.equal(correction.shouldCorrect(50,NaN,2000,-Infinity),false);
 assert.equal(correction.shouldCorrect(50,49,2250,-Infinity),false);
 correction.reset();
 assert.equal(correction.shouldCorrect(50,49,3000,-Infinity),false);
 assert.equal(correction.shouldCorrect(50,48,3500,-Infinity,false,'stable'),false);
 assert.equal(correction.shouldCorrect(50,48,4500,-Infinity,false,'stable'),false);
 assert.equal(correction.shouldCorrect(50,48,5000,-Infinity,false,'stable'),true);
});

test('shared seek conversion matches achievable calibration and browser-room authority bounds',()=>{
 const discord={...room,current:{...room.current!,duration:180}};
 assert.equal(sharedSeekPosition(discord,0,5),0);
 assert.equal(calibratedPlaybackPosition(discord,sharedSeekPosition(discord,0,5),5),5);
 assert.equal(sharedSeekPosition(discord,179,-5),179.9);
 assert.equal(calibratedPlaybackPosition(discord,sharedSeekPosition(discord,179,-5),-5),174.9);
 const browser={...discord,mode:undefined};
 assert.equal(sharedSeekPosition(browser,179.9),179);
 assert.equal(sharedSeekPosition({...browser,current:{...browser.current!,duration:.5}},.4),0);
});

test('a known held sample age preserves the actual remaining lease beyond the RTT cap', () => {
 const next=compensateDelivery({...room,position:42,syncValidForMs:5000},6000,4900);
 assert.equal(next.syncValidForMs,100);
 assert.equal(next.position,46.9);
 assert.equal(playbackTarget(next,1000,1101).playing,false);
});
test('seek-induced buffering keeps the repeated-lag backoff; a new source forgets it',()=>{
 const correction=createPlaybackCorrection();
 let at=-Infinity,seeks=0;
 for(let now=0;now<=60000;now+=250){
  const target=50+now/1000;
  if(correction.shouldCorrect(target,target-.8,now,at)){seeks++;at=now;correction.reset();}
 }
 assert(seeks<=5,`buffering after each seek does not restart the backoff (${seeks})`);
 correction.forget();
 assert.equal(correction.shouldCorrect(200,199.2,70000,at),false);
 assert.equal(correction.shouldCorrect(200.75,199.95,70750,at),true,'a new source is corrected without the old backoff');
});
test('a muted video closes a small steady lag by speed and then leaves it alone',()=>{
 const nudge=createSilentNudge();
 let lag=.4,rate=1,until=0,starts=0;
 for(let now=0;now<=30000;now+=250){
  if(rate!==1&&now>=until)rate=1;
  if(rate===1){const plan=nudge.plan(lag,now);if(plan){starts++;rate=plan.rate;until=now+plan.ms;lag-=(plan.rate-1)*plan.ms/1000;}}
 }
 assert.equal(starts,1);
 assert(Math.abs(lag)<.001,String(lag));
});
test('speed nudges follow the direction and ignore noise, jumps and invalid readings',()=>{
 const run=(drift:(now:number)=>number)=>{const nudge=createSilentNudge();for(let now=0;now<=1500;now+=250){const plan=nudge.plan(drift(now),now);if(plan)return plan;}return null;};
 assert.deepEqual(run(()=>-.5),{rate:.75,ms:2000});
 assert.deepEqual(run(()=>.5),{rate:1.25,ms:2000});
 assert.equal(run(()=>.05),null);
 assert.equal(run(()=>1.5),null,'a large lag still needs a seek');
 assert.equal(run(()=>NaN),null);
 assert.equal(run(now=>now%500?.3:-.3),null,'alternating readings are not a lag');
});
test('a lag that keeps returning is nudged less and less often',()=>{
 const nudge=createSilentNudge();let starts=0;
 for(let now=0;now<=120000;now+=250)if(nudge.plan(.3,now))starts++;
 assert(starts>=2&&starts<=6,String(starts));
 nudge.forget();
 assert.equal(nudge.plan(.3,130000),null);
 assert(nudge.plan(.3,130500)===null&&nudge.plan(.3,131000)!==null,'a new source starts fresh');
});
test('a late video jumps at once inside what is loaded, and otherwise loads first',()=>{
 const catchUp=createCatchUp();
 assert.equal(catchUp.holds(3.5,8,0),false,'the target is already loaded');
 assert.equal(catchUp.holds(3.5,2,1000),true,'a jump would throw the loaded part away');
 assert.equal(catchUp.holds(3.5,3,5000),true);
 assert.equal(catchUp.holds(3.5,5,6000),false,'loaded far enough now');
 catchUp.jumped(3.5,5);
 assert.equal(catchUp.holds(3.5,2,7000),true,'a jump inside the buffer costs nothing, so the wait starts afresh');
});
test('a line too slow for the picture gets fewer and fewer jumps instead of one after another',()=>{
 const catchUp=createCatchUp(), jumps:number[]=[];
 for(let now=0;now<300000;now+=250)if(!catchUp.holds(5,1,now)){catchUp.jumped(5,1);jumps.push(now);}
 assert.deepEqual(jumps,[10000,40250,130500]);
});
test('a long absence is caught up at once, and an unknown buffer keeps the old behavior',()=>{
 const catchUp=createCatchUp();
 assert.equal(catchUp.holds(120,3,0),false);
 catchUp.jumped(120,3);
 assert.equal(catchUp.holds(20,3,1000),false,'and again, for example after an advertisement');
 assert.equal(catchUp.holds(8,3,2000),true);
 assert.equal(catchUp.holds(8,3,12000),false,'the long jumps did not make this wait longer');
 catchUp.forget();
 assert.equal(catchUp.holds(5,Number.NaN,2000),false);
 assert.equal(catchUp.holds(-4,0,2000),false,'moving back is no catching up');
});
test('a stop to load starts the wait afresh, but nobody stays behind without end',()=>{
 const catchUp=createCatchUp();
 assert.equal(catchUp.holds(5,1,0),true);
 catchUp.stalled();
 assert.equal(catchUp.holds(8,2,11000),true,'what was just loaded is played first');
 catchUp.stalled();
 assert.equal(catchUp.holds(16,2,20000),false,'too far behind to wait');
});
test('stable mode calls a lag within its own tolerance in time',()=>{
 const catchUp=createCatchUp();
 catchUp.holds(5,1,0,1.5);catchUp.jumped(5,1);
 for(let now=1000;now<=62000;now+=1000)assert.equal(catchUp.holds(.8,.5,now,1.5),false);
 assert.equal(catchUp.holds(5,1,63000,1.5),true);
 assert.equal(catchUp.holds(5,1,73000,1.5),false);
});
test('a minute in time forgives earlier slow jumps',()=>{
 const catchUp=createCatchUp();
 catchUp.holds(5,1,0);catchUp.jumped(5,1);
 for(let now=1000;now<=62000;now+=1000)assert.equal(catchUp.holds(.1,1,now),false);
 assert.equal(catchUp.holds(5,1,63000),true);
 assert.equal(catchUp.holds(5,1,73000),false,'ten seconds again, not thirty');
});

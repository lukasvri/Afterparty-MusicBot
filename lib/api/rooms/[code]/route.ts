import {coreUrl,corePresence} from '@/lib/core-server';
import {readLiveState,liveRoom} from '@/lib/live-room';
import {api,body,row,publicRoom,mutate,limit} from '@/lib/server';
import {isDiscordRoomCode} from '@/services/core/src/concert-links';
type Context={params:Promise<{code:string}>};
export const GET=(request:Request,context:Context)=>api(async()=>{const allowed=limit(request,'room-read',360,60000);allowed.catch(()=>{});const code=(await context.params).code;if(isDiscordRoomCode(code)&&coreUrl()){await allowed;try{const live=readLiveState(await corePresence(undefined,code,request.signal));if(live)return liveRoom(live);}catch(error){if(request.signal.aborted)throw error;/* Durable state is offline in negotiated mode. */}}const [value]=await Promise.all([row(code),allowed]);return publicRoom(request,value,true,true,true);});
export const POST=(request:Request,context:Context)=>api(async()=>mutate(request,(await context.params).code,await body(request)));

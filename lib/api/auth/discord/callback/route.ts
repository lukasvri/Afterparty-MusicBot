import {oauthCallback,oauthPage} from '@/lib/discord-auth';
export async function GET(request:Request){try{return await oauthCallback(request);}catch{return Response.redirect(new URL(oauthPage(request)+'?login=failed',request.url),302);}}

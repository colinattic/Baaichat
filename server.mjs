import {androidAssociation} from './android-association.mjs';
import {renderInfo,publisherFor,ownershipMeta,adsRecord} from './info.mjs';
import {MAX_STORY} from './stories.mjs';
import {MAX_CLIP,CLIP_TYPES} from './clips.mjs';
import http from 'node:http';
import {pipeline} from 'node:stream/promises';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {groups,managePush,sendCallPush,callFace,missedHistory,missedCall,account,user,available,initialize,messages,findContact,sendPrivate,socialAction,avatarImage,postPhoto,commentMedia,clipUpload,clipRead,storyUpload,storyRead,storiesAction,accountPrivacy,canContact,accountVerification,stripeWebhook,accountSupport,accountSecurity,accountRecovery} from './auth.mjs';
await initialize();
const assets = new Map(await Promise.all([['/sign-in','sign-in.html','text/html'],['/create-account','create-account.html','text/html'],['/auth-page.css','auth-page.css','text/css'],['/auth-page.js','auth-page.js','text/javascript'],['/auth-navigation.js','auth-navigation.js','text/javascript'],['/forgot-password','forgot-password.html','text/html'],['/reset-password','reset-password.html','text/html'],['/verify-email','verify-email.html','text/html'],['/recovery-page.js','recovery-page.js','text/javascript'],['/header.js','header.js','text/javascript'],['/security','security.html','text/html'],['/security.css','security.css','text/css'],['/security.js','security.js','text/javascript'],['/info.css','info.css','text/css'],['/support.js','support.js','text/javascript'],['/clip-studio.css','clip-studio.css','text/css'],['/discovery.css','discovery.css','text/css'],['/attachments.js','attachments.js','text/javascript'],['/attachments.css','attachments.css','text/css'],['/groups.js','groups.js','text/javascript'],['/groups.css','groups.css','text/css'],['/app.webmanifest','app.webmanifest','application/manifest+json'],['/app-icon.svg','app-icon.svg','image/svg+xml'],['/app-icon-192.png','app-icon-192.png','image/png'],['/app-icon-512.png','app-icon-512.png','image/png'],['/app-icon-maskable.png','app-icon-maskable.png','image/png'],['/header-mark.svg','header-mark.svg','image/svg+xml'],['/call-alerts.js','call-alerts.js','text/javascript'],['/phone.svg','phone.svg','image/svg+xml'],['/ring.css','ring.css','text/css'],['/ring.js','ring.js','text/javascript'],['/camera.svg','camera.svg','image/svg+xml'],['/mic.svg','mic.svg','image/svg+xml'],['/hangup.svg','hangup.svg','image/svg+xml'],['/realtime.js','realtime.js','text/javascript'],['/realtime.css','realtime.css','text/css'],['/','call.html','text/html'],['/feed','feed.html','text/html'],['/feed.js','feed.js','text/javascript'],['/clips-player.js','clips-player.js','text/javascript'],['/clips-player.css','clips-player.css','text/css'],['/feed.css','feed.css','text/css'],['/call.js','call.js','text/javascript'],['/call.css','call.css','text/css'],['/messages','messages.html','text/html'],['/messages.js','messages.js','text/javascript'],['/message-crypto.js','message-crypto.js','text/javascript'],['/messages.css','messages.css','text/css']].map(async ([route,file,type])=>[route,[await readFile(new URL(file,import.meta.url)),type]])));
const rooms=new Map(), limits=new Map(), typing=new Map();
const typingKey=(sender,recipient)=>sender+':'+recipient;
const turnKey=process.env.TURN_KEY_ID?.trim(), turnSecret=process.env.TURN_KEY_API_TOKEN?.trim();
function takeLimit(key,max,now){let l=limits.get(key);if(!l||l.until<now){if(limits.size>=10000)return false;l={count:0,until:now+60000};limits.set(key,l);}return ++l.count<=max;}
async function iceServers(req,res,caller,now){
  if(!turnKey||!turnSecret){json(res,503,{error:'Video relay is not configured'});return null;}
  if(!takeLimit('turn:'+caller.id,5,now)||!takeLimit('turn:global',30,now)){json(res,429,{error:'Too many call attempts. Try in a minute.'});return null;}
  try{
    const response=await fetch('https://rtc.live.cloudflare.com/v1/turn/keys/'+encodeURIComponent(turnKey)+'/credentials/generate-ice-servers',{
      method:'POST',redirect:'error',headers:{Authorization:'Bearer '+turnSecret,'Content-Type':'application/json'},body:JSON.stringify({ttl:3900}),signal:AbortSignal.timeout(7000)
    });
    if(!response.ok){console.warn('TURN credential request failed:',response.status);throw Error('relay');}
    const data=await response.json();
    const servers=data.iceServers;
    if(!Array.isArray(servers)||!servers.some(s=>Array.isArray(s.urls)&&s.urls.some(u=>/^turns?:/.test(u))&&typeof s.username==='string'&&typeof s.credential==='string'))throw Error('relay response');
    return servers.map(s=>({...s,urls:(Array.isArray(s.urls)?s.urls:[s.urls]).filter(u=>u!=='stun:stun.cloudflare.com:443')})).filter(s=>s.urls.length);
  }catch{json(res,503,{error:'Video relay unavailable. Please try again shortly.'});return null;}
}
const token=()=>randomBytes(24).toString('base64url');
const valid=x=>typeof x==='string' && /^[A-Za-z0-9_-]{32}$/.test(x);
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
// The stream only wakes a tab. Session and contact permissions are checked again by incoming.
const alertStreams=new Map();
function wakeTabs(id){
 for(const stream of alertStreams.get(id)||[])if(!stream.destroyed)stream.write('data: check\n\n');
}
function wakeChat(id){
 for(const stream of alertStreams.get(id)||[])if(!stream.destroyed)stream.write('event: chat\ndata: refresh\n\n');
}
async function watchCalls(req,res){
 if(req.headers['sec-fetch-site']!=='same-origin')return res.writeHead(403).end();
 const actor=await user(req);
 if(!actor)return res.writeHead(204).end();
 const streams=alertStreams.get(actor.id)||new Set();
 if(streams.size>=4||!takeLimit('watch:'+actor.id,24,Date.now()))return res.writeHead(204).end();
 if(res.destroyed)return;
 res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-store, no-transform'});
 streams.add(res);alertStreams.set(actor.id,streams);
 res.write('retry: 3000\ndata: check\n\n');
 const keep=setInterval(()=>res.write(': alive\n\n'),20000);
 const renew=setTimeout(()=>res.end(),240000);
 res.once('close',()=>{
  clearInterval(keep);clearTimeout(renew);streams.delete(res);
  if(!streams.size)alertStreams.delete(actor.id);
 });
}
function closeRoom(r,reason){
 if(r.closed)return;
 r.closed=true;
 if(r.target&&!r.keys[1])wakeTabs(r.target);
 if(reason)r.queues[0].push({kind:reason});
 if(r.target&&!r.keys[1]&&reason!=='declined')void missedCall(r.users[0],r.target,r.audio).catch(()=>console.warn('Missed call alert unavailable'));
}
function prune(){const now=Date.now(); for(const [id,r] of rooms)if(!r.closed&&r.target&&!r.keys[1]&&r.until<=now)closeRoom(r,"unanswered");else if(r.expires<now||now-r.last>10*60e3){closeRoom(r);rooms.delete(id);}for(const [id,l] of limits)if(l.until<now)limits.delete(id);for(const [id,expires] of typing)if(expires<=now)typing.delete(id);}
setInterval(prune,60000).unref();
async function body(req,max=65536){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>max)throw Error('large');chunks.push(c);}return JSON.parse(Buffer.concat(chunks).toString());}
let clipUploadBusy=0,clipReadBusy=0,largeMessageBusy=0,discoveryBusy=0;
const server=http.createServer(async(req,res)=>{
res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Cache-Control','no-store');res.setHeader('Permissions-Policy','camera=(self), microphone=(self), geolocation=()');res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; media-src 'self' blob:; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
const path=req.url.split('?')[0];
// Keep the short body deadline for all requests except larger B-Clip uploads.
if(req.method!=='POST'||path!=='/api/clip-upload'){
 const deadline=setTimeout(()=>{if(!req.complete)req.destroy();},15000);
 req.once('close',()=>clearTimeout(deadline));
}
if(req.method==='GET'&&path==='/api/call-watch'){
 try{return await watchCalls(req,res);}catch{return res.writeHead(503).end();}
}
if(req.method==='GET'||req.method==='HEAD'){
if(path==='/clip-video'||path==='/story-media'){
 if(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))return json(res,403,{error:'Cross-origin request denied'});
 res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 if(clipReadBusy>=4)return json(res,503,{error:'Video service busy. Try again.'});clipReadBusy++;res.once('close',()=>clipReadBusy--);
 try{const actor=available?await user(req):null;if(!actor)return json(res,401,{error:'Sign in required'});
 if(!takeLimit('clip-read:'+actor.id,180,Date.now()))return json(res,429,{error:'Too many video requests'});
 const id=new URL(req.url,'http://localhost').searchParams.get('id');const v=await (path==='/story-media'?storyRead:clipRead)(id,actor,req.headers.range);
 if(v.invalid){res.writeHead(416,{'Content-Range':'bytes */'+v.total});return res.end();}
 const headers={'Content-Type':v.kind||'video/mp4','Accept-Ranges':'bytes','Content-Length':v.end-v.start+1};
 if(v.partial)headers['Content-Range']='bytes '+v.start+'-'+v.end+'/'+v.total;
 res.writeHead(v.partial?206:200,headers);
 if(req.method==='HEAD')return res.end();
 if(v.stream)return await pipeline(v.stream(),res);
 return res.end(v.bytes);
 }catch(e){if(res.headersSent)return res.destroy();return json(res,e.status||503,{error:e.status?e.message:'Video unavailable'});}
}
if(path==='/avatar'||path==='/post-photo'||path==='/comment-media'){
 if(req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site']))return json(res,403,{error:'Cross-origin request denied'});
 res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 try{
  const actor=available?await user(req):null;if(!actor)return json(res,401,{error:'Sign in required'});
  const now=Date.now();if(!takeLimit('avatar:'+actor.id,240,now))return json(res,429,{error:'Too many image requests'});
  const q=new URL(req.url,'http://localhost').searchParams;
  if(path==='/comment-media'){
    const media=await commentMedia(q.get('id'),actor);
    if(!media)return json(res,404,{error:'Image not found'});
    res.writeHead(200,{'Content-Type':media.type,'Content-Length':media.bytes.length});
    return res.end(req.method==='HEAD'?undefined:media.bytes);
  }
  const bytes=path==='/avatar'?await avatarImage(q.get('u'),q.get('v'),actor):await postPhoto(q.get('id'),actor);
  if(!bytes)return json(res,404,{error:'Image not found'});
  res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':bytes.length});return res.end(req.method==='HEAD'?undefined:bytes);
 }catch(e){return json(res,e.status||503,{error:e.status?e.message:'Image unavailable'});}
}
if(path==='/healthz')return json(res,200,{status:'ok'});
if(path==='/.well-known/assetlinks.json'){
 const links=androidAssociation(req.headers.host);
 if(!links)return json(res,404,{error:'Not found'});
 res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
 return res.end(req.method==='HEAD'?undefined:JSON.stringify(links));
}
const publisher=publisherFor(req.headers.host);
if(path==='/ads.txt'){
 if(!publisher)return json(res,404,{error:'Not found'});
 res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});return res.end(req.method==='HEAD'?undefined:adsRecord(publisher)+'\n');
}
const info=renderInfo(path,publisher);
if(info){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(req.method==='HEAD'?undefined:info);}

const a=assets.get(path);if(!a)return json(res,404,{error:'Not found'});
res.writeHead(200,{'Content-Type':a[1]==='image/png'?a[1]:a[1]+'; charset=utf-8'});return res.end(req.method==='HEAD'?undefined:publisher&&path==='/'?a[0].toString().replace('</head>',ownershipMeta(publisher)+'</head>'):a[0]);}
if(req.method==='POST'&&path==='/api/stripe/webhook'){
 if(!available)return json(res,503,{error:'Service unavailable'});
 if(!takeLimit('stripe-webhook:global',120,Date.now()))return json(res,429,{error:'Retry later'});
 try{let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>262144){json(res,413,{error:'Webhook too large'});return;}chunks.push(chunk);}return json(res,200,await stripeWebhook(Buffer.concat(chunks),req.headers['stripe-signature']));}
 catch(e){return json(res,e.status||503,{error:e.status?e.message:'Webhook processing failed'});}
}
if(req.method==='POST'&&['/api/clip-upload','/api/story-upload'].includes(path)){
 const story=path==='/api/story-upload',cap=story?MAX_STORY:MAX_CLIP,kind=req.headers['content-type'];
 if(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')return json(res,403,{error:'Cross-origin request denied'});
 if(story?!['image/jpeg','video/mp4'].includes(kind):!CLIP_TYPES.has(kind))return json(res,415,{error:story?'JPEG or MP4 required':'MP4, MOV or WebM video required'});
 const length=Number(req.headers['content-length']),tooLarge=story?'Story exceeds 3 MB':'Video exceeds 50 MB';
 if(length>cap)return json(res,413,{error:tooLarge});
 if(clipUploadBusy>=2)return json(res,503,{error:'Upload service busy. Try again.'});clipUploadBusy++;
 try{const actor=available?await user(req):null;if(!actor)return json(res,401,{error:'Sign in required'});
 if(!takeLimit((story?'story-upload:':'clip-upload:')+actor.id,story?3:6,Date.now()))return json(res,429,{error:'Try again in a minute.'});
 let caption;try{caption=decodeURIComponent(req.headers['x-clip-caption']||'');}catch{return json(res,400,{error:'Invalid caption'});}
 if(Array.from(caption.trim()).length>(story?200:300))return json(res,400,{error:story?'Caption exceeds 200 characters':'Caption exceeds 300 characters.'});
 // Browser uploads have a known size. Copy directly into one bounded buffer.
 const bytes=Number.isSafeInteger(length)?Buffer.alloc(length):null,chunks=[];
 let size=0;
 for await(const chunk of req){
  if(size+chunk.length>(bytes?.length??cap)){json(res,413,{error:tooLarge});return;}
  if(bytes)chunk.copy(bytes,size);else chunks.push(chunk);
  size+=chunk.length;
 }
 if(bytes&&size!==length)return json(res,400,{error:'Upload incomplete. Please retry.'});
 const data=bytes??Buffer.concat(chunks,size);
 chunks.length=0;
 return json(res,201,await (story?storyUpload(actor,kind,caption,data):clipUpload(actor,caption,data,kind,req.headers['x-clip-upload-id']??null,req.headers['x-post-audience'])));
 }catch(e){if(!e.status)console.warn('Media upload failed:',story?'story':'clip',e.code||'unknown');return json(res,e.status||503,{error:e.status?e.message:'Upload unavailable. Please try again.'});}finally{clipUploadBusy--;}
}
if(req.method==='POST'&&path==='/api/comment-upload'){
 if(req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')return json(res,403,{error:'Cross-origin request denied'});
 if(!req.headers['content-type']?.startsWith('application/json'))return json(res,415,{error:'JSON required'});
 if(clipUploadBusy>=2)return json(res,503,{error:'Upload service busy. Try again.'});
 clipUploadBusy++;
 try{
   const actor=available?await user(req):null;
   if(!actor)return json(res,401,{error:'Sign in required'});
   if(!takeLimit('comment-upload:'+actor.id,8,Date.now()))return json(res,429,{error:'Try again in a minute.'});
   let data;
   try{data=await body(req,1350000);}catch{return json(res,400,{error:'Invalid upload or file too large.'});}
   if(typeof data?.media!=='string')return json(res,400,{error:'Choose an image.'});
   return json(res,201,await socialAction(actor,{...data,action:'comment'}));
 }catch(e){return json(res,e.status||503,{error:e.status?e.message:'Upload unavailable'});}finally{clipUploadBusy--;}
}
if(req.method!=='POST'||!['/api/recovery','/api/security','/api/support','/api/groups','/api/call','/api/account','/api/messages','/api/social','/api/stories','/api/privacy','/api/verification'].includes(path))return json(res,404,{error:'Not found'});
if(req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')return json(res,403,{error:'Cross-origin request denied'});
if(!req.headers['content-type']?.startsWith('application/json'))return json(res,415,{error:'JSON required'});
const largeMessageRequest=['/api/groups','/api/messages'].includes(path)&&(!req.headers['content-length']||Number(req.headers['content-length'])>65536);
if(largeMessageRequest){
 if(!available||!await user(req).catch(()=>null))return json(res,401,{error:'Sign in required'});
 if(Number(req.headers['content-length'])>4000000)return json(res,413,{error:'Attachment is too large'});
 if(largeMessageBusy>=4)return json(res,429,{error:'Upload service busy. Try again shortly.'});
 largeMessageBusy++;res.once('close',()=>largeMessageBusy--);
}
let b;try{b=await body(req,path==='/api/groups'?4000000:path==='/api/messages'?4000000:path==='/api/social'?490000:65536);}catch{return json(res,400,{error:'Invalid request'});}
if(!b||typeof b!=='object')return json(res,400,{error:'Invalid request'});
if(path==='/api/account'){try{return json(res,200,await account(req,res,b));}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Account service unavailable'});}}
if(path==='/api/recovery'){try{return json(res,200,await accountRecovery(req,res,b));}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Account recovery unavailable'});}}
if(!available)return json(res,503,{error:'Account service unavailable'});let caller=null;try{caller=await user(req);}catch{return json(res,503,{error:'Account service unavailable'});}if(!caller)return json(res,401,{error:path==='/api/messages'?'Sign in to view messages':path==='/api/social'?'Sign in to view the feed':'Sign in required'});
const now=Date.now();prune();
if(path==='/api/security'){
 const actions=['get','change_password','revoke','revoke_others'];
 if(!actions.includes(b.action))return json(res,400,{error:'Invalid action'});
 if(!takeLimit('security:'+caller.id+':'+(b.action==='get'?'read':'write'),b.action==='get'?30:4,now))return json(res,429,{error:'Too many requests. Try again in a minute.'});
 try{return json(res,200,await accountSecurity(req,res,caller,b));}
 catch(e){return json(res,e.status||503,{error:e.status?e.message:'Security settings unavailable'});}
}
if(path==='/api/support'){
 const limits={list:40,create:4,close:12,admin_list:40,admin_reply:20};
 if(typeof b.action!=='string'||!Object.hasOwn(limits,b.action))return json(res,400,{error:'Invalid action'});
 if(!takeLimit('support:'+caller.id+':'+b.action,limits[b.action],now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 try{return json(res,200,await accountSupport(caller,b));}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Support temporarily unavailable'});}
}
if(path==='/api/groups'){
 const cap={list:45,create:4,accept:20,leave:24,send:40,history:70,payload:40,join:5,poll:180,signal:200,hangup:15};
 if(!Object.hasOwn(cap,b.action)||typeof b.action!=='string')return json(res,400,{error:'Unsupported action'});
 if(!takeLimit('group:'+caller.id+':'+b.action,cap[b.action],now))return json(res,429,{error:'Please try again shortly.'});
 try{const result=await groups(caller,b,()=>iceServers(req,res,caller,now));if(result)return json(res,200,result);return;}
 catch(e){return json(res,e.status||503,{error:e.status?e.message:'Group temporarily unavailable'});}
}
if(path==='/api/verification'){
 const actions=['get','apply','checkout','refresh','portal','admin_list','admin_review'];if(!actions.includes(b.action))return json(res,400,{error:'Invalid action'});
 if(!takeLimit('verify:'+caller.id+':'+b.action,['checkout','refresh','portal','apply'].includes(b.action)?4:30,now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 try{return json(res,200,await accountVerification(caller,b));}catch(e){if(!e.status)console.warn('Verification action failed:',e.code||'unknown');return json(res,e.status||503,{error:e.status?e.message:'Verification unavailable'});}
}
if(path==='/api/privacy'){
 const actions=['get','save','activity','block','unblock','approve','decline','remove_follower'];if(!actions.includes(b.action))return json(res,400,{error:'Invalid action'});
 if(b.action==='activity'&&b.accountId!==caller.id)return json(res,409,{error:'Account changed. Please reload.'});
 if(!takeLimit('privacy:'+caller.id+':'+b.action,b.action==='get'?30:15,now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 try{return json(res,200,await accountPrivacy(caller,b,req));}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Privacy settings unavailable'});}
}
if(path==='/api/stories'){
 const actions=['list','seen','react','viewers','highlight','highlights','delete','report','mod_list','mod_remove','mod_restore'];if(!actions.includes(b.action))return json(res,400,{error:'Invalid action'});
 if(!takeLimit('stories:'+caller.id+':'+b.action,b.action==='report'?8:60,now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 try{return json(res,200,await storiesAction(caller,b));}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Stories temporarily unavailable'});}
}
if(path==='/api/social'){
 if(b.media!==undefined)return json(res,400,{error:'Use the comment upload form.'});
 const actions=['clip_storage','discover_feed','discover_summary','feed','post','people','delete','like','comments','comment','edit_comment','delete_comment','like_comment','pin_comment','profile','connections','edit_profile','follow','save','notifications','notification_read','report','mod_list','mod_remove','mod_restore','mod_dismiss','mod_suspend','mod_unsuspend'];
 if(!actions.includes(b.action))return json(res,400,{error:'Invalid action'});
 const max=b.action.startsWith('mod_')?20:b.action==='report'?8:b.action==='post'?8:['comment','edit_comment'].includes(b.action)?15:['people','discover_feed','discover_summary'].includes(b.action)?15:b.action==='edit_profile'?8:60;
 if(!takeLimit('social:'+caller.id+':'+b.action,max,now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 const discovery=b.action.startsWith('discover_');
 if(discovery){if(discoveryBusy>=4)return json(res,429,{error:'Discovery is busy. Try again shortly.'});discoveryBusy++;}
 try{return json(res,200,await socialAction(caller,b));}catch(e){if(!e.status)console.warn('Social action failed:',e.code||'unknown');return json(res,e.status||503,{error:e.status?e.message:'Social feed temporarily unavailable'});}finally{if(discovery)discoveryBusy--;}
}
if(path==='/api/messages'){
 const max=['device_challenge','device_request','device_confirm'].includes(b.action)?6:b.action==='send'?20:b.action==='edit'?20:b.action==='text_batch'?40:b.action==='inbox'?30:b.action==='react'?45:b.action==='find'?15:b.action==='typing'?60:b.action==='payload'?180:b.action==='key_register'?8:100;
 if(!takeLimit('dm:'+caller.id+':'+(['send','edit','react','delete','find','list','inbox','history','seen','typing','payload','text_batch','key_register','history_batch','history_store','device_status','device_request','device_challenge','device_confirm'].includes(b.action)?b.action:'invalid'),max,now))return json(res,429,{error:'Too many requests. Try again shortly.'});
 try{
   if(b.action==='send'&&typeof b.encrypted==='string'&&b.encrypted.length>16000&&!takeLimit('dm:large:'+caller.id,5,now))return json(res,429,{error:'Too many large messages. Try again in a minute.'});
   if(b.action==='typing'){
     if(typeof b.active!=='boolean')return json(res,400,{error:'Invalid typing status'});
     const contact=await findContact(b.username,caller);
     if(b.active&&!await canContact(caller.id,contact.id,'dm'))return json(res,403,{error:'This account is not accepting messages.'});
     const key=typingKey(caller.username,contact.username);
     if(!b.active)typing.delete(key);
     else{if(typing.size>=10000&&!typing.has(key))return json(res,429,{error:'Typing service busy'});typing.set(key,Date.now()+6500);}
     return json(res,200,{ok:true});
   }
   const result=await messages(caller,b,req.headers['user-agent'],req);
   if(b.action==='inbox')wakeChat(caller.id);
   if(b.action==='delete'||b.action==='react'){
    wakeChat(caller.id);
    if(result.notify)wakeChat(result.notify);
    return json(res,200,b.action==='react'?{revision:result.revision}:{ok:true});
   }
   if(b.action==='history')result.typing=(typing.get(typingKey(b.username.trim().toLowerCase(),caller.username))||0)>Date.now()&&await canContact(result.contact.id,caller.id,'dm');
   if(b.action==='send'||b.action==='edit'){
    if(b.action==='send')typing.delete(typingKey(caller.username,b.username.trim().toLowerCase()));
    wakeChat(b.recipientId);wakeChat(caller.id);
   }
   return json(res,200,result);
 }catch(e){return json(res,e.status||503,{error:e.status?e.message:'Messaging unavailable'});}
}
if(['push_on','push_off','push_status'].includes(b.action)){
 if(req.headers['sec-fetch-site']!=='same-origin')return json(res,403,{error:'Use the BaaiChat site.'});
 if(!takeLimit('push:'+caller.id,24,now))return json(res,429,{error:'Try later'});
 try{const result=await managePush(req,b);return json(res,result.error?400:200,result);}
 catch{return json(res,503,{error:'Could not update call notifications.'});}
}
if(b.action==='incoming'||b.action==='decline'||b.action==='missed'){
 if(!takeLimit('ring:'+caller.id,100,now))return json(res,429,{error:'Try later'});
 if(b.action==='missed')return json(res,200,{items:await missedHistory(caller.id)});
 for(const [room,r] of rooms){
  if(r.target!==caller.id||r.keys[1]||r.closed)continue;
  if(b.action==='decline'){
   if(b.room!==room)continue;
   closeRoom(r,'declined');return json(res,200,{ok:true});
  }
  if(await canContact(r.users[0],caller.id,'call')&&!r.closed&&!r.keys[1]&&r.until>Date.now())
   return json(res,200,{call:{room,username:r.name,avatar:await callFace(r.users[0]),audio:r.audio,remaining:r.until-Date.now()}});
 }
 return json(res,200,{call:null});
}
if(b.action==='create'||b.action==='join'){
const ip=req.socket.remoteAddress||'unknown';let l=limits.get(ip);if(!l||l.until<now){l={count:0,until:now+60000};limits.set(ip,l);}if(++l.count>80)return json(res,429,{error:'Try later'});
if(b.action==='create'){let target=null;if(b.to!==undefined){try{target=await findContact(b.to,caller);if(!await canContact(caller.id,target.id,'call'))return json(res,403,{error:'This account is not accepting calls.'});}catch(e){return json(res,e.status||503,{error:e.status?e.message:'Unable to find contact'});}}if(rooms.size>=500)return json(res,503,{error:'Call service busy'});const servers=await iceServers(req,res,caller,now);if(!servers)return;if(rooms.size>=500)return json(res,503,{error:'Call service busy'});if(target){
 for(const r of rooms.values()){
  if(!r.closed&&(r.target||r.keys[1])&&(r.target===target.id||r.users.includes(target.id)||r.target===caller.id||r.users.includes(caller.id)))
   return json(res,409,{error:'Line busy. Try again shortly.'});
 }
}
const room=token(),key=token(),audio=!!target&&b.audio===true;
rooms.set(room,{keys:[key,null],target:target?.id||null,name:caller.username,audio,until:Date.now()+45000,users:[caller.id,null],queues:[[],[]],last:now,expires:now+3600000,closed:false});
if(target){
 wakeTabs(target.id);
 const pendingRoom=rooms.get(room);
 void sendCallPush(target.id,caller.id,pendingRoom.until,()=>!pendingRoom.closed&&!pendingRoom.keys[1])
  .catch(()=>console.warn('Call push unavailable'));
}
return json(res,201,{room,key,role:0,iceServers:servers});}
if(!valid(b.room))return json(res,400,{error:'Invalid invite'});
const r=rooms.get(b.room);if(!r||r.closed||r.target&&r.target!==caller.id)return json(res,404,{error:'Invite expired or unavailable'});if(r.audio!==(b.audio===true))return json(res,409,{error:'Call type changed. Please try again.'});if(r.keys[1])return json(res,409,{error:'Call is full'});if(caller&&r.users[0]===caller.id)return json(res,409,{error:'Use a different account to join this call'});try{if(!await canContact(r.users[0],caller.id,'call')||(!r.target&&!await canContact(caller.id,r.users[0],'call')))return json(res,403,{error:'Call unavailable due to privacy settings.'});}catch{return json(res,503,{error:'Call privacy check unavailable'});}const servers=await iceServers(req,res,caller,now);if(!servers)return;if(rooms.get(b.room)!==r||r.closed||r.expires<Date.now()||r.target&&r.until<=Date.now())return json(res,404,{error:'Invite expired'});if(r.keys[1])return json(res,409,{error:'Call is full'});r.users[1]=caller.id;const key=token();r.keys[1]=key;if(r.target)wakeTabs(r.target);r.queues[0].push({kind:'ready'});r.last=now;return json(res,200,{room:b.room,key,role:1,iceServers:servers});}
if(!valid(b.room)||!valid(b.key))return json(res,403,{error:'Invalid session'});
const r=rooms.get(b.room),role=r?.keys.indexOf(b.key)??-1;if(role<0||(caller&&r.users[role]!==caller.id))return json(res,403,{error:'Session expired'});
r.last=now;
if(!r.closed&&r.users[1]&&(now-(r.privacyChecked||0)>3000)){
 try{if(!await canContact(r.users[0],r.users[1],'call')||(!r.target&&!await canContact(r.users[1],r.users[0],'call'))){r.closed=true;r.queues[0]=[{kind:'bye'}];r.queues[1]=[{kind:'bye'}];}r.privacyChecked=now;}catch{return json(res,503,{error:'Call privacy check unavailable'});}
}
if(b.action==='poll'){return json(res,200,{events:r.queues[role].splice(0),closed:r.closed});}
if(b.action==='leave'){closeRoom(r);r.queues[1-role].push({kind:'bye'});return json(res,200,{ok:true});}
if(r.closed)return json(res,410,{error:'Call ended'});
if(b.action==='signal'&&r.keys[1-role]&&['offer','answer','ice'].includes(b.kind)&&b.payload&&typeof b.payload==='object'){
const q=r.queues[1-role];if(q.length>=80)return json(res,429,{error:'Signal queue full'});q.push({kind:b.kind,payload:b.payload});return json(res,200,{ok:true});}
return json(res,400,{error:'Invalid signal'});
});
server.requestTimeout=300000;server.headersTimeout=10000;server.listen(Number(process.env.PORT||3000),'0.0.0.0');
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));







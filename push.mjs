import {generateVAPIDKeys,sendNotification} from 'web-push';
import {createHash} from 'node:crypto';

const providers=new Set(['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com']);
const digest=value=>createHash('sha256').update(value).digest('hex');
function validSubscription(s){
 if(typeof s?.endpoint!=='string'||s.endpoint.length>2048)return false;
 try{
  const url=new URL(s.endpoint);
  if(url.protocol!=='https:'||url.port||url.username||url.password||url.hash||url.href!==s.endpoint)return false;
  if(!providers.has(url.hostname)&&!/^([a-z0-9-]+\.)+notify\.windows\.com$/.test(url.hostname))return false;
  if(url.hostname==='fcm.googleapis.com'&&!url.pathname.startsWith('/fcm/send/'))return false;
  return url.pathname.length>5&&typeof s.keys?.auth==='string'&&typeof s.keys?.p256dh==='string'&&
   /^[a-zA-Z0-9_-]{22}$/.test(s.keys.auth)&&/^[a-zA-Z0-9_-]{87}$/.test(s.keys.p256dh)&&Buffer.from(s.keys.p256dh,'base64url')[0]===4;
 }catch{return false;}
}
export async function createCallPush(pool,send=sendNotification){
 await pool.query('CREATE TABLE IF NOT EXISTS call_push_config(singleton BOOLEAN PRIMARY KEY CHECK(singleton),pub TEXT NOT NULL,priv TEXT NOT NULL)');
 await pool.query(`CREATE TABLE IF NOT EXISTS call_push_devices(
   endpoint_hash TEXT PRIMARY KEY, session_hash VARCHAR(64) UNIQUE NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
   subscription JSONB NOT NULL,updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 const pair=generateVAPIDKeys();
 await pool.query('INSERT INTO call_push_config VALUES(true,$1,$2) ON CONFLICT DO NOTHING',[pair.publicKey,pair.privateKey]);
 const {pub,priv}=(await pool.query('SELECT pub,priv FROM call_push_config WHERE singleton')).rows[0];
 const vapidDetails={subject:'https://baaichat-2.onrender.com/',publicKey:pub,privateKey:priv};
 async function manage(sessionHash,b){
  if(b.action==='push_status'){
   const result=await pool.query('SELECT endpoint_hash FROM call_push_devices WHERE session_hash=$1',[sessionHash]);
   return {publicKey:pub,enabled:!!result.rowCount,match:!!result.rowCount&&typeof b.endpoint==='string'&&result.rows[0].endpoint_hash===digest(b.endpoint)};
  }
  if(b.action==='push_off'){
   await pool.query('DELETE FROM call_push_devices WHERE session_hash=$1',[sessionHash]);
   return {enabled:false};
  }
  const s=b.subscription;
  if(b.action!=='push_on'||!validSubscription(s))return {error:'Unsupported browser push subscription.'};
  const data={endpoint:s.endpoint,keys:{auth:s.keys.auth,p256dh:s.keys.p256dh}};
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await c.query('DELETE FROM call_push_devices WHERE session_hash=$1',[sessionHash]);
   await c.query(`INSERT INTO call_push_devices(endpoint_hash,session_hash,subscription) VALUES ($1,$2,$3)
    ON CONFLICT(endpoint_hash) DO UPDATE SET session_hash=excluded.session_hash,subscription=excluded.subscription,updated_at=now()`,
    [digest(data.endpoint),sessionHash,JSON.stringify(data)]);
   await c.query('COMMIT');return {enabled:true};
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
 }
 async function ring(recipient,caller,until,active){
  const devices=await pool.query(`SELECT d.endpoint_hash,d.subscription,d.session_hash FROM call_push_devices d JOIN sessions s ON s.token_hash=d.session_hash
    WHERE s.account_id=$1 AND s.expires_at>now() AND bc_can_contact($2,$1,'call') ORDER BY d.updated_at DESC LIMIT 10`,[recipient,caller]);
  if(!active()||Date.now()>=until)return;
  await Promise.all(devices.rows.map(async d=>{
   if(!validSubscription(d.subscription))return;
   try{
    await send(d.subscription,JSON.stringify({until}),{vapidDetails,urgency:'high',TTL:Math.max(1,Math.floor((until-Date.now())/1000)),topic:'baaichat-call',timeout:6000});
   }catch(e){
    if([404,410].includes(e.statusCode))await pool.query('DELETE FROM call_push_devices WHERE endpoint_hash=$1 AND session_hash=$2',[d.endpoint_hash,d.session_hash]);
    else console.warn('Call push delivery failed',Number(e.statusCode)||0);
   }
  }));
 }
 return {manage,ring};
}

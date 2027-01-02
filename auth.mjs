import {editMessage} from './message-edits.mjs';
import {setReaction,reactionPage} from './message-reactions.mjs';
import {initializeMessageRetention,pruneTestMessages,currentMessage,currentMessageM,messageExpiry} from './message-retention.mjs';
import {initializeMessageDeletion,deleteMessage,missingMessages} from './message-deletion.mjs';
import {initializeActivity,pruneActivity,touchActivity} from './activity.mjs';
import {initHistoryCopies,historyTransfer,initDirectSessions,initMessageDevices,deviceAction,validDelivery} from './message-devices.mjs';
import {initializeRecovery,pruneRecovery,createRecoveryService,createResendDelivery,normalizeEmail} from './recovery.mjs';
import {initializeOnboarding,validateRegistration,createAccount} from './onboarding.mjs';
import {initializeSecurity,pruneSecurityEvents,deviceLabel,issueSession,securityAction} from './security.mjs';
import {initializeSupport,supportAction} from './support.mjs';
import {withMediaQuota} from './media-quota.mjs';
import {initGroups,groupAction} from './groups.mjs';
import {createCallPush} from './push.mjs';
let push;
export const managePush=(req,b)=>push.manage(hash(selectCookie(req)),b);
export const sendCallPush=(...args)=>push.ring(...args);
import {initializeVerification,verificationAction,handleStripeWebhook} from './verification.mjs';
import {initializePrivacy,privacyAction,contactAllowed} from './privacy.mjs';
import {initializeStories,uploadStory,readStory,storyAction} from './stories.mjs';
import {uploadClip,readClip} from './clips.mjs';
import pg from 'pg';
import {initializeSocial,social,readAvatar,readCommentMedia,readPostPhoto} from './social.mjs';
import {randomBytes,createHash,scrypt,timingSafeEqual,createPublicKey} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const hash=x=>createHash('sha256').update(x).digest('hex');
const secure=process.env.NODE_ENV==='production'||process.env.RENDER==='true';
const cookieName=secure?'__Host-baaichat':'baaichat';
const pool=process.env.DATABASE_URL?new pg.Pool({connectionString:process.env.DATABASE_URL,max:5,connectionTimeoutMillis:5000,idleTimeoutMillis:20000}):null;
export const available=!!pool;
const recovery=createRecoveryService({pool,derivePassword:passwordHash,delivery:createResendDelivery()});
const selectCookie=req=>(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.split('=')[1];
const cookie=(res,value,age)=>res.setHeader('Set-Cookie',cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''));
export async function initialize(){if(!pool)return;
await pool.query('CREATE TABLE IF NOT EXISTS accounts (id uuid PRIMARY KEY, username varchar(32) UNIQUE NOT NULL, password_hash varchar(128) NOT NULL, salt varchar(64) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())');
await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS message_key TEXT');
await pool.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS red_verified BOOLEAN NOT NULL DEFAULT false CHECK (NOT red_verified OR username='colinattic')");
await pool.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_moderator BOOLEAN NOT NULL DEFAULT false CHECK(NOT is_moderator OR username='colinattic')");
await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ');
// The original reserved account's grant is recorded in the December 2026 service logs.
// Save the month once, since this startup check runs again on every deployment.
await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS red_verified_month DATE');
const redGrant=await pool.query(`UPDATE accounts SET red_verified=true,is_moderator=true,
 red_verified_month=COALESCE(red_verified_month,CASE
  WHEN red_verified AND created_at < TIMESTAMPTZ '2027-01-01 00:00:00+00' THEN DATE '2026-12-01'
  ELSE date_trunc('month',now() AT TIME ZONE 'UTC')::date END)
 WHERE username='colinattic' RETURNING id`);
console.info('Reserved red verification account present:',redGrant.rowCount===1);

await initializeSocial(pool);
await initializeStories(pool);
await initializePrivacy(pool);
await initGroups(pool);
await initializeVerification(pool);
await initMessageDevices(pool);
await initializeSupport(pool);
await pool.query('CREATE TABLE IF NOT EXISTS sessions (token_hash varchar(64) PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL)');
await initDirectSessions(pool);
await initializeSecurity(pool);
await initializeOnboarding(pool);
await initializeRecovery(pool);
push=await createCallPush(pool);
await pool.query('CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions (expires_at)');
await pool.query("CREATE TABLE IF NOT EXISTS private_test_messages (id BIGSERIAL PRIMARY KEY, sender UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, recipient UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('text','call')), body TEXT NOT NULL CHECK (char_length(body) <= 2000), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), CHECK (sender <> recipient))");
await pool.query("ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ");
await pool.query("ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS encrypted_payload TEXT");
await pool.query("ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS dm_session_sender TEXT");
await initializeMessageRetention(pool);
await initializeMessageDeletion(pool);
await initHistoryCopies(pool);
await initializeActivity(pool);
await pool.query("CREATE INDEX IF NOT EXISTS private_test_messages_pair ON private_test_messages(sender,recipient,id DESC)");
await pool.query("CREATE INDEX IF NOT EXISTS private_test_messages_recipient ON private_test_messages(recipient,id DESC)");
await pruneTestMessages(pool);
setInterval(()=>{pool.query('DELETE FROM sessions WHERE expires_at < now()').catch(()=>{});pruneSecurityEvents(pool).catch(()=>{});pruneRecovery(pool).catch(()=>{});pruneActivity(pool).catch(()=>{});pruneTestMessages(pool).catch(()=>{});},3600000).unref();}
export async function user(req){if(!pool)return null;const t=selectCookie(req);if(!t||!/^[a-f0-9]{64}$/.test(t))return null;const r=await pool.query('SELECT a.id,a.username,a.red_verified,a.is_moderator,a.private_profile,bc_badge(a.id) AS verification FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=$1 AND s.expires_at>now() AND a.suspended_at IS NULL',[hash(t)]);return r.rows[0]||null;}
let concurrent=0;
async function passwordHash(password,salt){if(concurrent>=4)throw Object.assign(Error('Try again shortly'),{status:429});concurrent++;try{return await derive(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});}finally{concurrent--;}}
const limits=new Map();
function limit(req,name){const now=Date.now();for(const [k,v] of limits)if(v.until<now)limits.delete(k);const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'unknown').split(',').at(-1).trim();for(const [key,max] of [['ip:'+ip,15],['name:'+name,8]]){let x=limits.get(key);if(!x){if(limits.size>10000)throw Object.assign(Error('Try again shortly'),{status:429});x={n:0,until:now+600000};limits.set(key,x);}if(++x.n>max)throw Object.assign(Error('Too many attempts. Try again later.'),{status:429});}}
export async function account(req,res,b){
if(!pool)throw Object.assign(Error('Account registration is not configured'),{status:503});
if(b.action==='me'){
 const self=await user(req);
 if(self)self.activity_enabled=(await pool.query('SELECT 1 FROM bc_activity WHERE account_id=$1',[self.id])).rowCount>0;
 return {user:self};
}
if(b.action==='logout'){const t=selectCookie(req);if(t)await pool.query('DELETE FROM sessions WHERE token_hash=$1',[hash(t)]);cookie(res,'',0);return {ok:true};}
if(!['register','login'].includes(b.action))throw Object.assign(Error('Invalid action'),{status:400});
const username=typeof b.username==='string'?b.username.trim().toLowerCase():'',password=b.password;
if(!/^[a-z0-9_]{3,32}$/.test(username)||typeof password!=='string'||password.length<12||password.length>128)throw Object.assign(Error('Use a username of 3–32 letters, numbers or underscores and a password of 12–128 characters.'),{status:400});
limit(req,username);
const t=randomBytes(32).toString('hex'),tokenHash=hash(t),label=deviceLabel(req.headers['user-agent']);
let a,emailVerification=null;
if(b.action==='register'){
 if(username==='colinattic')throw Object.assign(Error('Username unavailable'),{status:409});
 const email=recovery.enabled?normalizeEmail(b.email):null;
 if(!recovery.enabled&&b.email)throw Object.assign(Error('Email verification is not available yet. Try again without an email.'),{status:503});
 const registration=validateRegistration(b),salt=randomBytes(16).toString('hex');
 const credentials={password_hash:(await passwordHash(password,salt)).toString('hex'),salt};
 a=await createAccount(pool,username,credentials,registration,tokenHash,label);
 if(email){
  emailVerification={required:true,sent:false};
  try{await recovery.issueVerification(req,a,tokenHash,email,null,true);emailVerification.sent=true;}catch{}
 }
}else{
 const r=await pool.query('SELECT id,username,password_hash,salt,red_verified,is_moderator,suspended_at,bc_badge(id) AS verification FROM accounts WHERE username=$1',[username]);
 a=r.rows[0];const candidate=await passwordHash(password,a?.salt||'dummy-fixed-salt');
 if(!a||!timingSafeEqual(candidate,Buffer.from(a.password_hash,'hex')))throw Object.assign(Error('Invalid username or password'),{status:401});
 if(a.suspended_at)throw Object.assign(Error('This account has been suspended by BaaiChat moderation.'),{status:403});
 await issueSession(pool,a.id,{password_hash:a.password_hash,salt:a.salt},tokenHash,label);
}
cookie(res,t,604800);
return {user:{id:a.id,username:a.username,red_verified:a.red_verified===true,is_moderator:a.is_moderator===true,verification:a.verification||null},...(emailVerification?{emailVerification}: {})};
}

export async function accountRecovery(req,res,b){
 if(b.action==='availability')return {enabled:recovery.enabled};
 if(!pool)throw Object.assign(Error('Account recovery unavailable.'),{status:503});
 if(b.action==='request_reset')return recovery.requestReset(req,b.email);
 if(b.action==='verify_email')return recovery.verifyEmail(req,b);
 if(b.action==='reset_password'){
  const result=await recovery.resetPassword(req,b,deviceLabel(req.headers['user-agent']));
  if(result.signInRequired)cookie(res,'',0);
  return result;
 }
 if(!['status','request_verification'].includes(b.action))throw Object.assign(Error('Invalid action.'),{status:400});
 const actor=await user(req),t=selectCookie(req);
 if(!actor||!t||!/^[a-f0-9]{64}$/.test(t))throw Object.assign(Error('Sign in required.'),{status:401});
 const sessionHash=hash(t);
 if(b.action==='status')return recovery.status(actor,sessionHash);
 return recovery.issueVerification(req,actor,sessionHash,b.email,b.currentPassword);
}
export async function accountSecurity(req,res,actor,b){
 const t=selectCookie(req);
 if(!t||!/^[a-f0-9]{64}$/.test(t))throw Object.assign(Error('Sign in required.'),{status:401});
 const result=await securityAction(pool,actor,hash(t),b,passwordHash);
 if(result.signInRequired)cookie(res,'',0);
 return result;
}

const dmError=(message,status=400)=>Object.assign(Error(message),{status});
export async function findContact(name,caller){
 const cleaned=typeof name==='string'?name.trim().toLowerCase():'';
 if(!/^[a-z0-9_]{3,32}$/.test(cleaned))throw dmError('Enter an exact username.');
 const r=await pool.query('SELECT id, username, message_key, bc_linked_keys(id) AS linked, red_verified,bc_badge(id) AS verification FROM accounts WHERE username=$1 AND id<>$2 AND suspended_at IS NULL AND NOT bc_blocked($2,id)',[cleaned,caller.id]);
 if(!r.rowCount)throw dmError('No matching user.',404);
 return r.rows[0];
}
export async function sendPrivate(caller,target,kind,body){
 if(caller.id===target.id||!['text','call'].includes(kind))throw dmError('Invalid message.');
 if(typeof body!=='string'||!body.trim()||body.length>2000)throw dmError('Enter a message of 1–2,000 characters.');
 const r=await pool.query(`INSERT INTO private_test_messages(sender,recipient,kind,body) SELECT $1::uuid,$2::uuid,$3::text,$4::text WHERE bc_can_contact($1,$2,CASE WHEN $3='call' THEN 'call' ELSE 'dm' END) RETURNING id,kind,body,created_at`,[caller.id,target.id,kind,body]);
 if(!r.rowCount)throw dmError('This account is not accepting contact.',403);return r.rows[0];
}
function validMessageKey(key){
 if(typeof key!=='string'||key.length>200||!/^[A-Za-z0-9+/]+={0,2}$/.test(key))return false;
 try{const der=Buffer.from(key,'base64');if(der.toString('base64')!==key)return false;const pub=createPublicKey({key:der,format:'der',type:'spki'});return pub.asymmetricKeyType==='ec'&&pub.asymmetricKeyDetails?.namedCurve==='prime256v1'&&pub.export({type:'spki',format:'der'}).equals(der);}catch{return false;}
}
function validEncrypted(payload){
 if(typeof payload!=='string'||payload.length>3800000)return false;
 try{const e=JSON.parse(payload);return e.v===1&&typeof e.s==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(e.s)&&typeof e.i==='string'&&/^[A-Za-z0-9+/]{16}$/.test(e.i)&&typeof e.c==='string'&&e.c.length>=24&&e.c.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(e.c)&&Object.keys(e).sort().join(',')==='c,i,s,v';}catch{return false;}
}
export async function messages(caller,b,ua,req){
 if(['device_status','device_request','device_challenge','device_confirm'].includes(b.action))
  return deviceAction(pool,caller,b,deviceLabel(ua),validMessageKey);
 if(b.action==='history_batch'||b.action==='history_store')return historyTransfer(pool,caller,b,validEncrypted);
 if(b.action==='key_register'){
  if(b.accountId!=null&&b.accountId!==caller.id)throw dmError('Reload Messages for the current account.',401);
  if(!validMessageKey(b.key))throw dmError('Invalid encryption key.');
  await pool.query('UPDATE accounts SET message_key=$2 WHERE id=$1 AND message_key IS NULL',[caller.id,b.key]);
  const {rows:[a]}=await pool.query('SELECT message_key,bc_linked_keys(id) AS linked FROM accounts WHERE id=$1',[caller.id]);
  if(a&&b.direct===true&&a.message_key!==b.key&&!a.linked.includes(b.key)){
   const revoked=await pool.query('SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$2',[caller.id,b.key]);
   if(!revoked.rowCount){
    const session=await pool.query(`UPDATE sessions SET dm_browser_key=$3
     WHERE token_hash=$1 AND account_id=$2 AND expires_at>now()
       AND (dm_browser_key IS NULL OR dm_browser_key=$3)`,[hash(selectCookie(req)),caller.id,b.key]);
    if(!session.rowCount)throw dmError('Sign in again to register this browser.',401);
    return {ok:true,directOnly:true,primary:a.message_key,linked:a.linked};
   }
  }
  if(!a||!(a.message_key===b.key||a.linked.includes(b.key)))throw dmError('Link this browser from Messages on your original device.',409);
  return {ok:true,primary:a.message_key,linked:a.linked};
 }
 if(b.action==='delete'){
  const contact=await findContact(b.username,caller);
  return deleteMessage(pool,caller.id,contact.id,b);
 }
 if(b.action==='payload'){
  if(typeof b.id!=='string'||!/^([1-9][0-9]{0,18})$/.test(b.id)||BigInt(b.id)>9223372036854775807n)throw dmError('Invalid message.');
  const r=await pool.query(`SELECT encrypted_payload,dm_session_sender,edit_version,(SELECT ciphertext FROM bc_dm_history_copies WHERE account_id=$2 AND device_key=$3 AND message_id=$1) AS copy FROM private_test_messages WHERE id=$1 AND (sender=$2 OR recipient=$2) AND hidden_by IS DISTINCT FROM $2 AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=sender AND a.suspended_at IS NULL) AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=recipient AND a.suspended_at IS NULL) AND NOT bc_blocked(sender,recipient) AND ${currentMessage}`,[b.id,caller.id,typeof b.device==='string'?b.device:null]);
  if(!r.rows[0]?.encrypted_payload)throw dmError('Message unavailable.',404);
  if(r.rows[0].copy)return {historyCopy:r.rows[0].copy,edit_version:r.rows[0].edit_version};
  return {payload:r.rows[0].encrypted_payload,edit_version:r.rows[0].edit_version,sessionSender:r.rows[0].dm_session_sender};
 }
 if(b.action==='find'){const contact=await findContact(b.username,caller);const {rows:[keys]}=await pool.query('SELECT bc_dm_keys($1,$2) AS mine,bc_dm_keys($2,$1) AS theirs',[caller.id,contact.id]);contact.senderLinked=keys.mine;contact.linked=keys.theirs;return {contact};}
 if(b.action==='list'){
  const r=await pool.query(`SELECT a.username,a.red_verified,bc_badge(a.id) AS verification, bc_dm_activity($1,a.id) AS activity, max(m.created_at) AS latest, count(*) FILTER (WHERE m.recipient=$1 AND m.read_at IS NULL)::int AS unread FROM private_test_messages m
  JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END
  WHERE (m.sender=$1 OR m.recipient=$1) AND m.hidden_by IS DISTINCT FROM $1 AND a.suspended_at IS NULL AND NOT bc_blocked(m.sender,m.recipient) AND ${currentMessageM}
  GROUP BY a.id,a.username,a.red_verified ORDER BY latest DESC LIMIT 50`,[caller.id]);return {contacts:r.rows};
 }
 if(b.action==='history'){
  if(b.before!=null&&(typeof b.before!=='string'||!/^[1-9][0-9]{0,18}$/.test(b.before)||BigInt(b.before)>9223372036854775807n))
   throw dmError('Invalid history page.');
  const contact=await findContact(b.username,caller);
  const edits=[],missing=await missingMessages(pool,caller.id,contact.id,b.known,edits);
  const r=await pool.query(`SELECT id, sender=$1 AS mine, kind, body, created_at, read_at, edit_version, ${messageExpiry} AS expires_at,
   EXISTS(SELECT 1 FROM bc_dm_history_copies c WHERE c.account_id=$1 AND c.device_key=$3 AND c.message_id=private_test_messages.id) AS synced,
   encrypted_payload IS NOT NULL AS encrypted,COALESCE(octet_length(encrypted_payload)>700000,false) AS large FROM private_test_messages
  WHERE ((sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)) AND hidden_by IS DISTINCT FROM $1 AND NOT bc_blocked(sender,recipient) AND ${currentMessage} AND ($4::bigint IS NULL OR id<$4)
  ORDER BY id DESC LIMIT 101`,[caller.id,contact.id,typeof b.device==='string'?b.device:null,b.before??null]);
  const {rows:[self]}=await pool.query(`SELECT clock_timestamp() AS server_time,message_key AS primary_key,bc_linked_keys(id) AS linked,bc_dm_activity($1,$2) AS activity,
   bc_dm_keys(id,$2) AS direct,bc_dm_keys($2,id) AS theirs,
   EXISTS(SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$3) AS removed
   FROM accounts WHERE id=$1`,[caller.id,contact.id,typeof b.device==='string'?b.device:null]);
  const {activity}=self;delete self.activity;
  contact.linked=self.theirs;
  delete self.theirs;
  const messages=r.rows.slice(0,100).reverse(),ids=messages.map(m=>m.id);
  if(b.known)ids.push(...b.known);
  const reactions=await reactionPage(pool,caller.id,contact.id,ids,typeof b.device==='string'?b.device:null,b.reactions);
  return {missing,edits,hasMore:r.rows.length>100,messages,reactions,self,contact:{activity,id:contact.id,username:contact.username,key:contact.message_key,linked:contact.linked,red_verified:contact.red_verified,verification:contact.verification}};
 }
 if(b.action==='seen'){
  const contact=await findContact(b.username,caller);
  if(!Array.isArray(b.ids)||b.ids.length<1||b.ids.length>100||b.ids.some(id=>typeof id!=='string'||!/^([1-9][0-9]{0,18})$/.test(id)||BigInt(id)>9223372036854775807n))throw dmError('Invalid receipt IDs.');
  const r=await pool.query(`UPDATE private_test_messages SET read_at=now() WHERE sender=$1 AND recipient=$2 AND hidden_by IS DISTINCT FROM $2 AND read_at IS NULL AND id=ANY($3::bigint[]) AND NOT bc_blocked(sender,recipient) AND ${currentMessage} RETURNING id`,[contact.id,caller.id,b.ids]);
  return {updated:r.rows.map(x=>x.id)};
 }
 if(b.action==='send'||b.action==='react'||b.action==='edit'){
  if(b.action==='edit'&&(typeof b.encrypted!=='string'||b.encrypted.length>28672||b.direct!==true))
   throw dmError('Invalid message edit.');
  const contact=await findContact(b.username,caller);
  if(b.action==='react'){
   if(b.encrypted===null)return setReaction(pool,caller.id,contact.id,b);
   if(typeof b.encrypted!=='string'||b.encrypted.length>12288)throw dmError('Invalid reaction.');
  }
  const {rows:[own]}=await pool.query(`SELECT message_key,bc_linked_keys(id) AS linked,
   bc_dm_keys(id,$2) AS direct,bc_dm_keys($2,id) AS theirs FROM accounts WHERE id=$1`,[caller.id,contact.id]);
  if(!own?.message_key||!contact.message_key)throw dmError('Both participants must enable encryption first.',409);
  const sessionOnly=b.senderKey!==own.message_key&&!own.linked.includes(b.senderKey);
  if(sessionOnly&&(b.direct!==true||b.storyId!=null||!validMessageKey(b.senderKey)))
   throw dmError('Refresh Messages before sending.',409);
  const sessionHash=sessionOnly?hash(selectCookie(req)):null;
  const senders=[own.message_key,...own.direct],targets=[contact.message_key,...own.theirs];
  if(sessionOnly&&!senders.includes(b.senderKey)){
   if(own.direct.length-own.linked.length>=4)throw dmError('Sign out an unused session in Account security first.',409);
   senders.push(b.senderKey);
  }
  if(b.senderId!==caller.id||b.recipientId!==contact.id||!senders.includes(b.senderKey)||b.recipientKey!==contact.message_key||
    !validDelivery(b.encrypted,b.senderKey,[...senders,...targets],validEncrypted,senders.length===1&&targets.length===1))
    throw dmError('Messaging devices changed. Refresh and try again.',409);
  if(b.action==='edit')return editMessage(pool,caller.id,contact.id,b,{...own,sessionHash});
  if(b.action==='react')return setReaction(pool,caller.id,contact.id,b,{...own,sessionHash});
  const storyId=b.storyId??null;
  if(storyId!==null&&(typeof storyId!=='string'||!/^[1-9][0-9]{0,18}$/.test(storyId)||BigInt(storyId)>9223372036854775807n))
    throw dmError('Invalid story.');
  // Check access and the intended author at send time, even if the story was opened earlier.
  const r=await withMediaQuota(pool,caller.id,b.encrypted.length,db=>db.query(`
    WITH sent AS (
    INSERT INTO private_test_messages(sender,recipient,kind,body,encrypted_payload,dm_session_sender,retained,edit_version)
    SELECT $1::uuid,$2::uuid,'text','[Encrypted message]',$3::text,$8::text,true,CASE WHEN $10::boolean THEN 0 END
    WHERE bc_dm_keys($1,$2)=$5::text[] AND bc_dm_keys($2,$1)=$6::text[]
      AND ($7::text IS NULL AND ($9=(SELECT message_key FROM accounts WHERE id=$1) OR $9=ANY(bc_linked_keys($1)))
       OR $7 IS NOT NULL AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=$7 AND account_id=$1 AND expires_at>now())
        AND NOT EXISTS(SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$8)
        AND NOT EXISTS(SELECT 1 FROM bc_dm_sessions WHERE session_hash=$7 AND device_key<>$8))
      AND bc_can_contact($1,$2,'dm') AND ($4::bigint IS NULL OR EXISTS(
      SELECT 1 FROM stories s WHERE s.id=$4 AND s.author=$2 AND s.removed_at IS NULL
        AND s.expires_at>now() AND bc_can_view($1,s.author)))
    RETURNING id,created_at,edit_version), enrolled AS (
      INSERT INTO bc_dm_sessions(session_hash,peer_id,device_key)
      SELECT $7,$2,$8 FROM sent WHERE $7 IS NOT NULL ON CONFLICT DO NOTHING
    ) SELECT * FROM sent`,[caller.id,contact.id,b.encrypted,storyId,own.direct,own.theirs,sessionHash,sessionOnly?b.senderKey:null,b.senderKey,b.editableText===true&&b.direct===true&&storyId===null&&b.encrypted.length<=28672]));
  if(!r.rowCount)throw dmError(storyId?'Story unavailable or private replies are off.':'This account is not accepting messages.',403);
  return {message:r.rows[0]};
 }
 throw dmError('Invalid messaging action.');
}


export const socialAction=(caller,body)=>social(pool,caller,body);


export const avatarImage=(name,version,actor)=>readAvatar(pool,name,version,actor);



export const commentMedia=(id,actor)=>readCommentMedia(pool,id,actor);
export const postPhoto=(id,actor)=>readPostPhoto(pool,id,actor);


export const clipUpload=(actor,caption,bytes,kind,uploadId,audience)=>uploadClip(pool,actor,caption,bytes,kind,uploadId,audience);
export const clipRead=(id,actor,range)=>readClip(pool,id,actor,range);

export const storiesAction=(actor,b)=>storyAction(pool,actor,b);
export const storyUpload=(actor,kind,caption,bytes)=>uploadStory(pool,actor,kind,caption,bytes);
export const storyRead=(id,actor,range)=>readStory(pool,id,actor,range);

export const accountPrivacy=(actor,b,req)=>b.action==='activity'
 ?touchActivity(pool,actor.id,hash(selectCookie(req)))
 :privacyAction(pool,actor,b);
export const canContact=(sender,recipient,channel)=>contactAllowed(pool,sender,recipient,channel);

export const accountVerification=(actor,b)=>verificationAction(pool,actor,b);
export const stripeWebhook=(raw,signature)=>handleStripeWebhook(pool,raw,signature);

export async function missedCall(caller,recipient,audio=false){
 await pool.query(`INSERT INTO realtime_alerts(caller,recipient,event,audio_only)
 SELECT $1::uuid,$2::uuid,'missed',$3::boolean WHERE bc_can_contact($1,$2,'call')`,[caller,recipient,audio]);
}

export async function missedHistory(recipient){
 const result=await pool.query(`SELECT a.username,t.created_at,t.audio_only
 FROM realtime_alerts t JOIN accounts a ON a.id=t.caller
 WHERE t.recipient=$1 AND t.event='missed' AND t.created_at>=now()-interval '30 days'
 AND a.suspended_at IS NULL AND NOT bc_blocked($1,t.caller)
 ORDER BY t.id DESC LIMIT 25`,[recipient]);
 return result.rows;
}
export async function callFace(id){
 return (await pool.query('SELECT avatar_version FROM social_profiles WHERE account_id=$1',[id])).rows[0]?.avatar_version||null;
}

export const groups=(actor,b,getIce)=>groupAction(pool,actor,b,validEncrypted,getIce);

export const accountSupport=(actor,b)=>supportAction(pool,actor,b);

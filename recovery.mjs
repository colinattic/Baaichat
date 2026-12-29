import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const hash=value=>createHash('sha256').update(value).digest('hex');
const tokenOK=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const passwordOK=value=>typeof value==='string'&&value.length>=12&&value.length<=128;
const INVALID='This link is invalid or expired. Request a new link.';
const GENERIC='If this email belongs to an account with a verified recovery address, we’ll send a password-reset link.';
export const EMAIL_ORIGIN='https://www.baaichat.com';
export function normalizeEmail(value){
 if(typeof value!=='string')throw fail('Enter a valid email address.');
 const email=value.trim().toLowerCase(),parts=email.split('@');
 if(email.length>254||parts.length!==2||!parts[0]||parts[0].length>64||! /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(parts[0])||parts[0].startsWith('.')||parts[0].endsWith('.')||parts[0].includes('..')||! /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(parts[1]))throw fail('Enter a valid email address.');
 return email;
}
// Only a configured, verified BaaiChat sender is allowed. No secret or raw link is logged.
export function createResendDelivery(env=process.env,fetcher=fetch){
 const key=env.RESEND_API_KEY?.trim(),from=env.BAAICHAT_EMAIL_FROM?.trim();
 const enabled=env.BAAICHAT_EMAIL_ENABLED==='true'&&!!key&&typeof from==='string'&&/^[a-z0-9._+-]+@(?:[a-z0-9-]+\.)*baaichat\.com$/i.test(from);
 return {enabled,async send({to,subject,text}){
  if(!enabled)throw fail('Email delivery is not configured.',503);
  const res=await fetcher('https://api.resend.com/emails',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({from:'BaaiChat <'+from+'>',to:[to],subject,text}),signal:AbortSignal.timeout(8000)});
  if(!res.ok)throw fail('Email could not be sent. Please try again.',503);
 }};
}
export async function initializeRecovery(pool){
 await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS recovery_email VARCHAR(254)');
 await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS recovery_email_verified_at TIMESTAMPTZ');
 await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS accounts_verified_recovery_email ON accounts(lower(recovery_email)) WHERE recovery_email_verified_at IS NOT NULL');
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_recovery_tokens (
  token_hash VARCHAR(64) PRIMARY KEY, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK(purpose IN ('verify_email','reset_password')),
  email VARCHAR(254) NOT NULL, credential_salt VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE(account_id,purpose))`);
 await pool.query('CREATE INDEX IF NOT EXISTS bc_recovery_tokens_expiry ON bc_recovery_tokens(expires_at)');
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_recovery_requests (
  id BIGSERIAL PRIMARY KEY, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK(purpose IN ('verify_email','reset_password')), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query('CREATE INDEX IF NOT EXISTS bc_recovery_requests_account ON bc_recovery_requests(account_id,purpose,created_at DESC)');
 await pruneRecovery(pool);
}
export async function pruneRecovery(pool){
 await pool.query('DELETE FROM bc_recovery_tokens WHERE expires_at<=now()');
 await pool.query("DELETE FROM bc_recovery_requests WHERE created_at<now()-interval '24 hours'");
}
async function tx(pool,work){
 const c=await pool.connect();
 try{await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
const accountSQL='SELECT id,password_hash,salt,suspended_at,recovery_email,recovery_email_verified_at FROM accounts WHERE id=$1';
async function lockedAccount(c,id){return (await c.query(accountSQL+' FOR UPDATE',[id])).rows[0]||null;}
async function active(c,id,sessionHash){
 if(!tokenOK(sessionHash))throw fail('Sign in required.',401);
 const r=await c.query('SELECT 1 FROM sessions WHERE account_id=$1 AND token_hash=$2 AND expires_at>now()',[id,sessionHash]);
 if(!r.rows.length)throw fail('Your session has expired. Sign in again.',401);
}
function samePassword(a,derived){return Buffer.isBuffer(derived)&&derived.length===64&&/^[a-f0-9]{128}$/.test(a.password_hash)&&timingSafeEqual(derived,Buffer.from(a.password_hash,'hex'));}
function message(purpose,email,token){
 if(purpose==='verify_email')return {to:email,subject:'Verify your BaaiChat recovery email',text:'Confirm this email address for account recovery. Open the secure link and choose Verify email. The link expires in 60 minutes and can be used once.\n\n'+EMAIL_ORIGIN+'/verify-email#token='+token+'\n\nIf you did not request this, ignore this email. BaaiChat will never ask for your password by email.'};
 return {to:email,subject:'Reset your BaaiChat password',text:'To reset your password, open this secure link and choose a new password. The link expires in 20 minutes and can be used once. All existing sessions will be signed out when you reset your password.\n\n'+EMAIL_ORIGIN+'/reset-password#token='+token+'\n\nIf you did not request this, ignore this email. Your password has not changed.'};
}
// Volatile, bounded recipient/IP throttles complement durable per-account request limits.
// The keys are salted hashes and expire; addresses and IPs are not recorded in logs.
function makeLimits(){
 const values=new Map(),secret=randomBytes(32).toString('hex');
 return (key,max,ms)=>{
  const now=Date.now();for(const [k,v] of values)if(v.until<=now)values.delete(k);
  key=hash(secret+key);let v=values.get(key);
  if(!v){if(values.size>=12000)return false;v={until:now+ms,count:0};values.set(key,v);}
  if(v.count>=max)return false;v.count++;return true;
 };
}
export function createRecoveryService({pool,derivePassword,delivery,schedule=fn=>setImmediate(fn)}){
 const limit=makeLimits();
 const enabled=!!delivery?.enabled&&!!pool;
 const requireDelivery=()=>{if(!enabled)throw fail('Email verification and recovery are not available yet.',503);};
 const requestKey=req=>String(req?.headers?.['x-forwarded-for']||req?.socket?.remoteAddress||'unknown').split(',').at(-1).trim().slice(0,128);
 function guard(req,purpose,max=8){
  if(!limit('ip:'+purpose+':'+requestKey(req),max,60000)||!limit('global:'+purpose,80,60000))throw fail('Too many requests. Try again shortly.',429);
 }
 async function reserve(c,a,email,purpose){
  if(!a||a.suspended_at)return null;
  const {rows}=await c.query(`SELECT count(*)::int AS hourly, count(*) FILTER (WHERE created_at>now()-interval '90 seconds')::int AS recent
   FROM bc_recovery_requests WHERE account_id=$1 AND purpose=$2 AND created_at>now()-interval '1 hour'`,[a.id,purpose]);
  if(rows[0].recent>0||rows[0].hourly>=3)return null;
  const token=randomBytes(32).toString('hex'),digest=hash(token),minutes=purpose==='verify_email'?60:20;
  await c.query(`INSERT INTO bc_recovery_tokens(token_hash,account_id,purpose,email,credential_salt,expires_at)
   VALUES($1,$2,$3,$4,$5,now()+($6::int * interval '1 minute'))
   ON CONFLICT(account_id,purpose) DO UPDATE SET token_hash=EXCLUDED.token_hash,email=EXCLUDED.email,credential_salt=EXCLUDED.credential_salt,created_at=now(),expires_at=EXCLUDED.expires_at`,[digest,a.id,purpose,email,a.salt,minutes]);
  await c.query('INSERT INTO bc_recovery_requests(account_id,purpose) VALUES($1,$2)',[a.id,purpose]);
  return {token,digest,email,purpose};
 }
 async function deliver(reserved){
  try{await delivery.send(message(reserved.purpose,reserved.email,reserved.token));}
  catch{
   // Keep the cooldown even after a failed send; delete only this exact token.
   await pool.query('DELETE FROM bc_recovery_tokens WHERE token_hash=$1',[reserved.digest]).catch(()=>{});
   throw fail('Email could not be sent. Try again in a few minutes.',503);
  }
 }
 async function status(actor,sessionHash){
  if(!actor?.id)throw fail('Sign in required.',401);
  await active(pool,actor.id,sessionHash);
  const a=(await pool.query(accountSQL,[actor.id])).rows[0];
  if(!a||a.suspended_at)throw fail('Sign in required.',401);
  const pending=(await pool.query("SELECT email,expires_at FROM bc_recovery_tokens WHERE account_id=$1 AND purpose='verify_email' AND credential_salt=$2 AND expires_at>now()",[actor.id,a.salt])).rows[0];
  return {enabled,email:a.recovery_email_verified_at?a.recovery_email:null,verified:!!a.recovery_email_verified_at,pendingEmail:pending?.email??null,pendingExpiresAt:pending?.expires_at??null};
 }
 async function issueVerification(req,actor,sessionHash,email,currentPassword,fresh=false){
  requireDelivery();if(!actor?.id)throw fail('Sign in required.',401);
  guard(req,'verify',6);email=normalizeEmail(email);
  const snapshot=(await pool.query(accountSQL,[actor.id])).rows[0];
  if(!snapshot||snapshot.suspended_at)throw fail('Sign in required.',401);
  if(!fresh){
   await active(pool,actor.id,sessionHash);
   if(!passwordOK(currentPassword))throw fail('Enter your current password.');
   if(!samePassword(snapshot,await derivePassword(currentPassword,snapshot.salt)))throw fail('Current password is incorrect.',403);
  }
  if(!limit('recipient:verify:'+email,5,3600000))throw fail('Too many email requests. Try again later.',429);
  const reserved=await tx(pool,async c=>{
   const a=await lockedAccount(c,actor.id);
   if(!a||a.suspended_at)throw fail('Sign in required.',401);
   await active(c,a.id,sessionHash);
   if(a.salt!==snapshot.salt||a.password_hash!==snapshot.password_hash)throw fail('Account credentials changed. Sign in again.',409);
   if(a.recovery_email_verified_at)throw fail('This account already has a verified recovery email.',409);
   const result=await reserve(c,a,email,'verify_email');
   if(!result)throw fail('Wait before requesting another email.',429);
   return result;
  });
  await deliver(reserved);return {sent:true};
 }
 async function requestReset(req,email){
  requireDelivery();guard(req,'reset_request',6);
  try{email=normalizeEmail(email);}catch{return {message:GENERIC};}
  if(!limit('recipient:reset:'+email,5,3600000))return {message:GENERIC};
  // Queue lookup, token creation and delivery after the generic response. A known
  // address and an unknown address take the same response path. No raw token persists.
  schedule(async()=>{try{
   const found=(await pool.query('SELECT id FROM accounts WHERE lower(recovery_email)=$1 AND recovery_email_verified_at IS NOT NULL AND suspended_at IS NULL',[email])).rows[0];
   if(!found)return;
   const reserved=await tx(pool,async c=>{
    const a=await lockedAccount(c,found.id);
    if(!a||a.suspended_at||!a.recovery_email_verified_at||a.recovery_email!==email)return null;
    return reserve(c,a,email,'reset_password');
   });
   if(reserved)await deliver(reserved);
  }catch{} });
  return {message:GENERIC};
 }
 async function lookup(token,purpose){
  if(!tokenOK(token))throw fail(INVALID);
  const digest=hash(token);
  const row=(await pool.query('SELECT account_id,email,credential_salt FROM bc_recovery_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at>now()',[digest,purpose])).rows[0];
  if(!row)throw fail(INVALID);return {digest,row};
 }
 async function consume(req,token,purpose,newPassword,confirmPassword,label){
  requireDelivery();guard(req,'consume',10);
  if(purpose==='reset_password'&&(!passwordOK(newPassword)||newPassword!==confirmPassword))throw fail('Enter matching passwords of 12–128 characters.');
  const {digest,row}=await lookup(token,purpose);
  const salt=purpose==='reset_password'?randomBytes(16).toString('hex'):null;
  const nextHash=salt?(await derivePassword(newPassword,salt)).toString('hex'):null;
  let notice;
  try{
   await tx(pool,async c=>{
    // Lock account first, then token, matching the issuance and login lock order.
    const a=await lockedAccount(c,row.account_id);
    const current=(await c.query('SELECT email,credential_salt FROM bc_recovery_tokens WHERE token_hash=$1 AND account_id=$2 AND purpose=$3 AND expires_at>now() FOR UPDATE',[digest,row.account_id,purpose])).rows[0];
    if(!a||a.suspended_at||!current||current.credential_salt!==a.salt||current.email!==row.email)throw fail(INVALID);
    if(purpose==='verify_email'){
     if(a.recovery_email_verified_at)throw fail(INVALID);
     await c.query('UPDATE accounts SET recovery_email=$2,recovery_email_verified_at=now() WHERE id=$1',[a.id,current.email]);
     await c.query('DELETE FROM bc_recovery_tokens WHERE account_id=$1 AND purpose=$2',[a.id,purpose]);
    }else{
     if(!a.recovery_email_verified_at||a.recovery_email!==current.email)throw fail(INVALID);
     await c.query('UPDATE accounts SET password_hash=$2,salt=$3 WHERE id=$1',[a.id,nextHash,salt]);
     await c.query('DELETE FROM sessions WHERE account_id=$1',[a.id]);
     await c.query('DELETE FROM bc_recovery_tokens WHERE account_id=$1',[a.id]);
     await c.query("INSERT INTO bc_security_events(account_id,event,device_label) VALUES($1,'password_changed',$2)",[a.id,label||'Unknown device']);
     await c.query('DELETE FROM bc_security_events WHERE id IN (SELECT id FROM bc_security_events WHERE account_id=$1 ORDER BY id DESC OFFSET 100)',[a.id]);
     notice={to:current.email,subject:'Your BaaiChat password was reset',text:'Your BaaiChat password was changed through your verified recovery email. All sessions were signed out. If you did not make this change, contact support at '+EMAIL_ORIGIN+'/support.'};
    }
   });
  }catch(e){if(e.code==='23505')throw fail('This email is already verified for another account. Choose a different recovery email.',409);throw e;}
  if(notice)schedule(()=>delivery.send(notice).catch(()=>{}));
  return purpose==='verify_email'?{verified:true}:{signInRequired:true};
 }
 return {enabled,status,issueVerification,requestReset,verifyEmail:(req,b)=>consume(req,b.token,'verify_email'),resetPassword:(req,b,label)=>consume(req,b.token,'reset_password',b.newPassword,b.confirmPassword,label)};
}

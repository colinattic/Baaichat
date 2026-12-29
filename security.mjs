import { randomBytes, timingSafeEqual } from 'node:crypto';

const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const validPassword=x=>typeof x==='string'&&x.length>=12&&x.length<=128;
const validHash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const allowedActions=new Set(['get','change_password','revoke','revoke_others']);

// Derive a broad label only; never retain raw User-Agent strings or IP addresses.
export function deviceLabel(header){
 const ua=typeof header==='string'?header.slice(0,1024):'';
 const os=/iPhone|iPod/i.test(ua)?'iPhone':/iPad/i.test(ua)?'iPad':/Android/i.test(ua)?'Android':/Windows/i.test(ua)?'Windows':/Macintosh|Mac OS X/i.test(ua)?'Mac':/Linux/i.test(ua)?'Linux':'Unknown device';
 const browser=/Edg(?:A|iOS)?\//i.test(ua)?'Edge':/OPR\/|Opera/i.test(ua)?'Opera':/Firefox\/|FxiOS\//i.test(ua)?'Firefox':/Chrome\/|CriOS\//i.test(ua)?'Chrome':/Safari\//i.test(ua)?'Safari':'Unknown browser';
 return browser+' on '+os;
}
export async function initializeSecurity(pool){
 await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS security_id UUID NOT NULL DEFAULT gen_random_uuid()');
 await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS signed_in_at TIMESTAMPTZ');
 await pool.query("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_label VARCHAR(64) NOT NULL DEFAULT 'Unknown device'");
 await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS sessions_security_id ON sessions(security_id)');
 await pool.query('CREATE INDEX IF NOT EXISTS sessions_account_expiration ON sessions(account_id,expires_at)');
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_security_events (
 id BIGSERIAL PRIMARY KEY, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 event TEXT NOT NULL CHECK(event IN ('login','password_changed','session_revoked','other_sessions_revoked')),
 device_label VARCHAR(64) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query('CREATE INDEX IF NOT EXISTS bc_security_events_account ON bc_security_events(account_id,id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS bc_security_events_expiration ON bc_security_events(created_at)');
 await pruneSecurityEvents(pool);
}
export const pruneSecurityEvents=pool=>pool.query("DELETE FROM bc_security_events WHERE created_at < now()-interval '30 days'");
async function transaction(pool,work){
 const c=await pool.connect();
 try{await c.query('BEGIN');const r=await work(c);await c.query('COMMIT');return r;}
 catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
 finally{c.release();}
}
async function event(c,id,kind,label){
 await c.query('INSERT INTO bc_security_events(account_id,event,device_label) VALUES($1,$2,$3)',[id,kind,label]);
 await c.query('DELETE FROM bc_security_events WHERE id IN (SELECT id FROM bc_security_events WHERE account_id=$1 ORDER BY id DESC OFFSET 100)',[id]);
}
async function lockedAccount(c,id){
 const {rows}=await c.query('SELECT password_hash,salt,suspended_at FROM accounts WHERE id=$1 FOR UPDATE',[id]);
 if(!rows[0]||rows[0].suspended_at)throw fail('Sign in required.',401);
 return rows[0];
}
function sameCredentials(a,b){return a.password_hash===b.password_hash&&a.salt===b.salt;}
async function activeSession(c,id,sessionHash){
 const {rows}=await c.query('SELECT security_id,device_label FROM sessions WHERE account_id=$1 AND token_hash=$2 AND expires_at>now()',[id,sessionHash]);
 if(!rows[0])throw fail('Your session has expired. Sign in again.',401);
 return rows[0];
}
// Lock the account when issuing sessions so a password change cannot be raced by
// a login which verified the previous password just before the change.
export async function issueSessionInTransaction(c,id,credentials,tokenHash,label){
 const actual=await lockedAccount(c,id);
 if(!sameCredentials(actual,credentials))throw fail('Account credentials changed. Sign in again.',409);
 await c.query("INSERT INTO sessions(token_hash,account_id,expires_at,signed_in_at,device_label) VALUES($1,$2,now()+interval '7 days',now(),$3)",[tokenHash,id,label]);
 await event(c,id,'login',label);
}
export function issueSession(pool,id,credentials,tokenHash,label){
 return transaction(pool,c=>issueSessionInTransaction(c,id,credentials,tokenHash,label));
}
function samePassword(candidate,stored){
 return typeof stored==='string'&&/^[0-9a-f]{128}$/.test(stored)&&Buffer.isBuffer(candidate)&&candidate.length===64&&timingSafeEqual(candidate,Buffer.from(stored,'hex'));
}
export async function securityAction(pool,actor,sessionHash,b,derivePassword){
 if(!actor?.id||!validHash(sessionHash))throw fail('Sign in required.',401);
 if(!b||!allowedActions.has(b.action))throw fail('Invalid action.');
 const id=actor.id;
 const current=await activeSession(pool,id,sessionHash);
 if(b.action==='get'){
  const {rows:sessions}=await pool.query(`SELECT security_id AS id, device_label, signed_in_at, expires_at,
   token_hash=$2 AS current FROM sessions WHERE account_id=$1 AND expires_at>now()
   ORDER BY (token_hash=$2) DESC, signed_in_at DESC NULLS LAST, expires_at DESC LIMIT 100`,[id,sessionHash]);
  const {rows:events}=await pool.query("SELECT event,device_label,created_at FROM bc_security_events WHERE account_id=$1 AND created_at>=now()-interval '30 days' ORDER BY id DESC LIMIT 100",[id]);
  return {sessions,events};
 }
 if(!validPassword(b.currentPassword))throw fail('Enter your current password.');
 if(b.action==='change_password'&&(!validPassword(b.newPassword)||b.newPassword===b.currentPassword))throw fail('Choose a different password of 12–128 characters.');
 if(b.action==='revoke'&&(!validId(b.id)||b.id.toLowerCase()===current.security_id))throw fail('Choose another signed-in session.');
 const {rows}=await pool.query('SELECT password_hash,salt,suspended_at FROM accounts WHERE id=$1',[id]);
 const snapshot=rows[0];
 if(!snapshot||snapshot.suspended_at)throw fail('Sign in required.',401);
 if(!samePassword(await derivePassword(b.currentPassword,snapshot.salt),snapshot.password_hash))throw fail('Current password is incorrect.',403);
 const salt=b.action==='change_password'?randomBytes(16).toString('hex'):null;
 const passwordHash=salt?(await derivePassword(b.newPassword,salt)).toString('hex'):null;
 return transaction(pool,async c=>{
  const actual=await lockedAccount(c,id);
  if(!sameCredentials(actual,snapshot))throw fail('Account credentials changed. Sign in again.',409);
  const session=await activeSession(c,id,sessionHash);
  if(b.action==='change_password'){
   await c.query('UPDATE accounts SET password_hash=$2,salt=$3 WHERE id=$1',[id,passwordHash,salt]);
   await c.query('DELETE FROM sessions WHERE account_id=$1',[id]);
   await event(c,id,'password_changed',session.device_label);
   return {signInRequired:true};
  }
  const result=await c.query(b.action==='revoke'?
   'DELETE FROM sessions WHERE account_id=$1 AND security_id=$3 AND token_hash<>$2 AND expires_at>now()':
   'DELETE FROM sessions WHERE account_id=$1 AND token_hash<>$2 AND expires_at>now()',
   b.action==='revoke'?[id,sessionHash,b.id]:[id,sessionHash]);
  if(b.action==='revoke'&&!result.rowCount)throw fail('Session no longer available. Refresh your devices.',409);
  if(result.rowCount)await event(c,id,b.action==='revoke'?'session_revoked':'other_sessions_revoked',session.device_label);
  return {revoked:result.rowCount};
 });
}

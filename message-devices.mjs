// The first browser keeps its non-exportable private key. Linking and removal
// both require opening a fresh challenge encrypted to that browser.
import {createHash,randomBytes} from 'node:crypto';
import './message-crypto.js';
const C=globalThis.BaaiCrypto;
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=(msg,status=400)=>Object.assign(Error(msg),{status});
const invalid=()=>fail('This code is invalid or expired. Generate a new code on the new device.',409);
export async function initMessageDevices(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_message_devices(
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE, device_key text NOT NULL,
  label text NOT NULL, linked_at timestamptz, code_hash text, expires_at timestamptz,
  PRIMARY KEY(account_id,device_key))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_removed(
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,device_key text NOT NULL,
  PRIMARY KEY(account_id,device_key))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_device_challenges(
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  proof_hash text NOT NULL, primary_key text NOT NULL, device_key text NOT NULL,
  operation text NOT NULL, code_hash text, expires_at timestamptz NOT NULL)`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_linked_keys(uid uuid) RETURNS text[] LANGUAGE sql STABLE AS $$
   SELECT ARRAY(SELECT device_key FROM bc_message_devices WHERE account_id=uid AND linked_at IS NOT NULL ORDER BY device_key)
 $$`);
}
// Signing in is sufficient to initiate a DM. Only a successful send enrolls
// this session for replies from that peer. Groups use bc_linked_keys only.
export async function initDirectSessions(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_sessions(
  session_hash varchar(64) REFERENCES sessions(token_hash) ON DELETE CASCADE,
  peer_id uuid REFERENCES accounts(id) ON DELETE CASCADE, device_key text NOT NULL,
  PRIMARY KEY(session_hash,peer_id))`);
 await pool.query(`CREATE INDEX IF NOT EXISTS bc_dm_peer ON bc_dm_sessions(peer_id,session_hash)`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_dm_keys(owner_id uuid,other_id uuid)
 RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT ARRAY(
   SELECT unnest(bc_linked_keys(owner_id))
   UNION
   SELECT d.device_key FROM bc_dm_sessions d JOIN sessions s ON s.token_hash=d.session_hash
   WHERE s.account_id=owner_id AND d.peer_id=other_id AND s.expires_at>now()
     AND NOT EXISTS(SELECT 1 FROM bc_dm_removed r WHERE r.account_id=owner_id AND r.device_key=d.device_key)
   ORDER BY 1)
 $$`);
}

export async function deviceAction(pool,actor,b,label,validKey){
 const id=actor.id;
 if(b.action==='device_status'){
  const {rows:[a]}=await pool.query(`SELECT message_key FROM accounts WHERE id=$1`,[id]);
  const {rows}=await pool.query('SELECT device_key AS key,label,linked_at FROM bc_message_devices WHERE account_id=$1 AND linked_at IS NOT NULL ORDER BY linked_at',[id]);
  return {primary:a.message_key,devices:rows};
 }
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const {rows:[a]}=await db.query('SELECT message_key FROM accounts WHERE id=$1 AND suspended_at IS NULL FOR UPDATE',[id]);
  if(!a?.message_key)throw fail('Open Messages on your original device first.',409);
  await db.query('DELETE FROM bc_message_devices WHERE account_id=$1 AND expires_at<=now()',[id]);
  const {rows}=await db.query('SELECT * FROM bc_message_devices WHERE account_id=$1',[id]);
  let result;
  if(b.action==='device_request'){
   if(!validKey(b.key)||a.message_key===b.key||rows.some(r=>r.linked_at&&r.device_key===b.key))throw fail('Check the messaging device on this browser.');
   if(rows.length>=8&&!rows.some(r=>r.device_key===b.key))throw fail('Wait five minutes before requesting another code.',429);
   const code=randomBytes(5).toString('hex').toUpperCase();
   await db.query(`INSERT INTO bc_message_devices(account_id,device_key,label,code_hash,expires_at)
    VALUES ($1,$2,$3,$4,now()+interval '5 minutes')
    ON CONFLICT(account_id,device_key) DO UPDATE SET label=excluded.label,code_hash=excluded.code_hash,expires_at=excluded.expires_at`,[id,b.key,label,hash(code)]);
   result={code};
  }else if(b.action==='device_challenge'){
   const op=b.operation;
   const device=op==='link'&&typeof b.code==='string'&&/^[A-F0-9]{10}$/.test(b.code)?
    rows.find(r=>!r.linked_at&&r.code_hash===hash(b.code)):
    op==='remove'&&rows.find(r=>r.linked_at&&r.device_key===b.key);
   if(!device)throw invalid();
   const ephemeral=await C.generate(),proof=randomBytes(32).toString('hex');
   const key=await C.shared(ephemeral,a.message_key);
   const purpose='device:'+op+':'+device.device_key;
   const encrypted=await C.seal(key,purpose,id,{proof});
   await db.query('DELETE FROM bc_device_challenges WHERE account_id=$1',[id]);
   await db.query(`INSERT INTO bc_device_challenges(account_id,proof_hash,primary_key,device_key,operation,code_hash,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,now()+interval '90 seconds')`,[id,hash(proof),a.message_key,device.device_key,op,device.code_hash]);
   result={encrypted,ephemeral:ephemeral.publicKey,key:device.device_key,label:device.label};
  }else if(b.action==='device_confirm'){
   if(typeof b.proof!=='string'||!/^[a-f0-9]{64}$/.test(b.proof))throw invalid();
   const {rows:[proof]}=await db.query(`DELETE FROM bc_device_challenges WHERE account_id=$1 AND primary_key=$2
     AND proof_hash=$3 AND expires_at>now() RETURNING *`,[id,a.message_key,hash(b.proof)]);
   if(!proof)throw invalid();
   if(proof.operation==='link'){
    if(rows.filter(r=>r.linked_at).length>=3)throw fail('Remove a linked browser first. You can link up to three.',409);
    const link=await db.query(`UPDATE bc_message_devices SET linked_at=now(),code_hash=NULL,expires_at=NULL
     WHERE account_id=$1 AND device_key=$2 AND code_hash=$3 AND expires_at>now()`,[id,proof.device_key,proof.code_hash]);
    if(!link.rowCount)throw invalid();
    await db.query('DELETE FROM bc_dm_removed WHERE account_id=$1 AND device_key=$2',[id,proof.device_key]);
   }else{
    await db.query('INSERT INTO bc_dm_removed(account_id,device_key) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,proof.device_key]);
    await db.query('DELETE FROM bc_message_devices WHERE account_id=$1 AND device_key=$2',[id,proof.device_key]);
   }
   result={ok:true};
  }else throw fail('Invalid device action.');
  await db.query('COMMIT');
  return result;
 }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}

// A v2 envelope wraps the same random message key once per intended browser.
// Never accept an old or incomplete device list after linking or revocation.
export function validDelivery(payload,from,targets,validV1,allowLegacy){
 if(typeof payload!=='string'||payload.length>3800000)return false;
 const keys=[...new Set(targets)];
 if(allowLegacy&&validV1(payload))return true;
 try{
  const e=JSON.parse(payload);
  return e.v===2&&e.from===from&&validV1(e.body)&&Array.isArray(e.wraps)&&e.wraps.length===keys.length&&
   keys.every(key=>e.wraps.some(w=>w.key===key&&typeof w.box==='string'&&w.box.length<=512&&validV1(w.box)));
 }catch{return false}
}

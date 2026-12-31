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
 await pool.query(`ALTER TABLE bc_message_devices ADD COLUMN IF NOT EXISTS sync_hash text,
  ADD COLUMN IF NOT EXISTS sync_until timestamptz,
  ADD COLUMN IF NOT EXISTS recovery_box text`);
 await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS bc_one_recovery ON bc_message_devices(account_id) WHERE recovery_box IS NOT NULL');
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
 await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS dm_browser_key text');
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
   -- Let a sole signed-in browser receive the first new DM. This does
   -- not grant access to groups, history or permanent device membership.
   SELECT s.dm_browser_key FROM sessions s
   WHERE s.account_id=owner_id AND s.expires_at>now() AND s.dm_browser_key IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM sessions other WHERE other.account_id=owner_id
                    AND other.expires_at>now() AND other.token_hash<>s.token_hash)
     AND NOT EXISTS(SELECT 1 FROM bc_dm_removed r WHERE r.account_id=owner_id AND r.device_key=s.dm_browser_key)
     AND NOT EXISTS(SELECT 1 FROM accounts a WHERE a.id=owner_id AND a.message_key=s.dm_browser_key)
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
  const {rows}=await pool.query('SELECT device_key AS key,label,linked_at,recovery_box FROM bc_message_devices WHERE account_id=$1 AND linked_at IS NOT NULL ORDER BY linked_at',[id]);
  return {accountId:id,primary:a.message_key,devices:rows};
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
    (op==='remove'||op==='sync')&&rows.find(r=>r.linked_at&&r.device_key===b.key);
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
    // Only a confirmed primary-key proof can enroll the new recovery device.
    if(b.backup!=null){
     if(typeof b.backup!=='string'||!/^v1[.][A-Za-z0-9+/]{16}[.][A-Za-z0-9+/]{160,400}={0,2}$/.test(b.backup))
      throw fail('Invalid encrypted recovery key.');
     if(rows.some(d=>d.recovery_box))throw fail('Recovery is already set up.',409);
     await db.query("UPDATE bc_message_devices SET label='Message recovery', recovery_box=$3 WHERE account_id=$1 AND device_key=$2",[id,proof.device_key,b.backup]);
    }
    await db.query('DELETE FROM bc_dm_removed WHERE account_id=$1 AND device_key=$2',[id,proof.device_key]);
   }else if(proof.operation==='remove'){
    await db.query('INSERT INTO bc_dm_removed(account_id,device_key) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,proof.device_key]);
    await db.query('DELETE FROM bc_message_devices WHERE account_id=$1 AND device_key=$2',[id,proof.device_key]);
   }
   result={ok:true};
   if(proof.operation==='sync'||(proof.operation==='link'&&b.includeHistory===true)){
    const ticket=randomBytes(32).toString('hex');
    const grant=await db.query(`UPDATE bc_message_devices SET sync_hash=$3,sync_until=now()+interval '15 minutes'
     WHERE account_id=$1 AND device_key=$2 AND linked_at IS NOT NULL`,[id,proof.device_key,hash(ticket)]);
    if(!grant.rowCount)throw invalid();
    result.ticket=ticket;
   }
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


// History is sealed in the original browser for exactly one approved device.
// Removing a device or deleting the underlying message also deletes its copies.
export async function initHistoryCopies(pool){
 // Explicit opt-in on new inserts only. Restarting cannot extend a legacy message.
 await pool.query(`ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS retained boolean NOT NULL DEFAULT false,
   ADD COLUMN IF NOT EXISTS hidden_by uuid[] NOT NULL DEFAULT '{}'`);
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_history_copies(
  account_id uuid NOT NULL, device_key text NOT NULL,
  message_id bigint REFERENCES private_test_messages(id) ON DELETE CASCADE,
  ciphertext text NOT NULL,
  PRIMARY KEY(account_id,device_key,message_id),
  FOREIGN KEY(account_id,device_key) REFERENCES bc_message_devices(account_id,device_key) ON DELETE CASCADE)`);
 await pool.query('CREATE INDEX IF NOT EXISTS bc_history_message ON bc_dm_history_copies(message_id)');
}

const eligible=`(m.sender=$1 OR m.recipient=$1) AND m.encrypted_payload IS NOT NULL
 AND (m.retained OR m.created_at>=now()-interval '7 days') AND NOT ($1=ANY(m.hidden_by)) AND m.created_at<=d.linked_at
 AND NOT bc_blocked(m.sender,m.recipient) AND a.suspended_at IS NULL`;
const messageId=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
export async function historyTransfer(pool,actor,b,validEncrypted){
 if(typeof b.ticket!=='string'||!/^[a-f0-9]{64}$/.test(b.ticket)||typeof b.key!=='string'||b.key.length>200)
  throw fail('Invalid history request.');
 const ids=[actor.id,b.key,hash(b.ticket)];
 const grant=`d.account_id=$1 AND d.device_key=$2 AND d.sync_hash=$3 AND d.sync_until>now() AND d.linked_at IS NOT NULL`;
 const authorized=await pool.query('SELECT 1 FROM bc_message_devices d WHERE '+grant,ids);
 if(!authorized.rowCount)throw fail('Sync expired. Start again from Devices.',403);
 if(b.action==='history_batch'){
  if(b.before!=null&&!messageId(b.before))throw fail('Invalid history page.');
  // Bound response size even for a page containing large files.
  const {rows}=await pool.query(`WITH candidates AS MATERIALIZED (
   SELECT m.id,octet_length(m.encrypted_payload) AS bytes
   FROM private_test_messages m JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END
   JOIN bc_message_devices d ON ${grant}
   WHERE ${eligible} AND ($4::bigint IS NULL OR m.id<$4)
    AND NOT EXISTS(SELECT 1 FROM bc_dm_history_copies c WHERE c.account_id=$1 AND c.device_key=$2 AND c.message_id=m.id)
   ORDER BY m.id DESC LIMIT 40
  ), page AS (SELECT id,sum(bytes) OVER(ORDER BY id DESC) AS total FROM candidates)
  SELECT m.id,m.sender,m.recipient,m.encrypted_payload AS payload,m.dm_session_sender AS "sessionSender",
    a.id AS peer,a.message_key AS key,bc_dm_keys(a.id,$1) AS linked
   FROM page JOIN private_test_messages m ON m.id=page.id
   JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END
   WHERE page.total<=3850000 ORDER BY m.id DESC`,[...ids,b.before??null]);
  return {rows};
 }
 if(b.action!=='history_store'||!Array.isArray(b.copies)||!b.copies.length||b.copies.length>40||
  !b.copies.every(c=>messageId(c?.id)&&validEncrypted(c.box)))throw fail('Invalid encrypted history.');
 const saved=await pool.query(`INSERT INTO bc_dm_history_copies(account_id,device_key,message_id,ciphertext)
  SELECT $1,$2,m.id,x.box FROM jsonb_to_recordset($4::jsonb) AS x(id bigint,box text)
  JOIN private_test_messages m ON m.id=x.id
  JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END
  JOIN bc_message_devices d ON ${grant}
  WHERE ${eligible} AND octet_length(x.box)<=octet_length(m.encrypted_payload)+64
  ON CONFLICT DO NOTHING`,[...ids,JSON.stringify(b.copies)]);
 return {saved:saved.rowCount};
}

// Lock the row so simultaneous deletions cannot leave an orphaned copy.
export async function deleteDirect(pool,id,b){
 if(!messageId(b.id)||!['me','everyone'].includes(b.scope))throw fail('Invalid deletion.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const {rows:[row]}=await db.query(`SELECT sender,recipient,hidden_by FROM private_test_messages
    WHERE id=$1 AND $2 IN(sender,recipient) AND NOT ($2=ANY(hidden_by)) FOR UPDATE`,[b.id,id]);
  if(!row||(b.scope==='everyone'&&row.sender!==id))throw fail('Message unavailable.',404);
  if(b.scope==='everyone'||row.hidden_by.length){
   await db.query('DELETE FROM private_test_messages WHERE id=$1',[b.id]);
  }else{
   await db.query('UPDATE private_test_messages SET hidden_by=array_append(hidden_by,$2::uuid) WHERE id=$1',[b.id,id]);
   await db.query('DELETE FROM bc_dm_history_copies WHERE message_id=$1 AND account_id=$2',[b.id,id]);
  }
  await db.query('COMMIT');
  return {ok:true};
 }catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
}

import {currentMessageM} from './message-retention.mjs';

const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const visible=`((m.sender=$1 AND m.recipient=$2) OR (m.sender=$2 AND m.recipient=$1))
 AND m.hidden_by IS DISTINCT FROM $1 AND NOT bc_blocked(m.sender,m.recipient) AND ${currentMessageM}`;

export async function initializeReactions(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_reactions(
  id bigserial PRIMARY KEY, message_id bigint NOT NULL REFERENCES private_test_messages(id) ON DELETE CASCADE,
  actor uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  ciphertext text NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 12288),
  session_sender text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(message_id,actor))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_reaction_copies(
  reaction_id bigint REFERENCES bc_dm_reactions(id) ON DELETE CASCADE,
  account_id uuid NOT NULL, device_key text NOT NULL, ciphertext text NOT NULL CHECK (octet_length(ciphertext)<=512),
  PRIMARY KEY(reaction_id,account_id,device_key),
  FOREIGN KEY(account_id,device_key) REFERENCES bc_message_devices(account_id,device_key) ON DELETE CASCADE)`);
}

// The parent lock serializes edits with deletion. The expected revision stops
// stale taps on a second device from clearing a newer reaction.
export async function setReaction(pool,actor,peer,b,keys){
 if(actor!==b.senderId||peer!==b.recipientId)throw fail('Reload this conversation.',409);
 if(!validId(b.id)||(b.expected!==null&&!validId(b.expected)))throw fail('Invalid reaction.');
 if(b.encrypted!==null&&(!keys||typeof b.encrypted!=='string'||Buffer.byteLength(b.encrypted)>12288))
  throw fail('Invalid reaction.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const parent=await db.query(`SELECT 1 FROM private_test_messages m WHERE m.id=$3 AND ${visible} FOR UPDATE`,[actor,peer,b.id]);
  if(!parent.rowCount)throw fail('Message unavailable.',404);
  const {rows:[old]}=await db.query('SELECT id FROM bc_dm_reactions WHERE message_id=$1 AND actor=$2',[b.id,actor]);
  if((old?.id??null)!==b.expected)throw fail('Reaction changed on another device. Try again.',409);
  if(old)await db.query('DELETE FROM bc_dm_reactions WHERE id=$1',[old.id]);
  let revision=null;
  if(b.encrypted!==null){
   // Use the same approved devices as DMs. Reacting cannot enroll a session.
   const saved=await db.query(`INSERT INTO bc_dm_reactions(message_id,actor,ciphertext,session_sender)
    SELECT $3,$1,$4,CASE WHEN $7::text IS NOT NULL THEN $8::text END
    WHERE bc_can_contact($1,$2,'dm') AND bc_dm_keys($1,$2)=$5::text[] AND bc_dm_keys($2,$1)=$6::text[]
     AND (($7 IS NULL AND ($8=(SELECT message_key FROM accounts WHERE id=$1) OR $8=ANY(bc_linked_keys($1))))
      OR ($7 IS NOT NULL AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=$7 AND account_id=$1 AND expires_at>now() AND dm_browser_key=$8)
       AND NOT EXISTS(SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$8)))
    RETURNING id`,[actor,peer,b.id,b.encrypted,keys.direct,keys.theirs,keys.sessionHash,b.senderKey]);
   if(!saved.rowCount)throw fail('Unable to react. Refresh this conversation.',403);
   revision=saved.rows[0].id;
  }
  await db.query('COMMIT');
  return {revision,notify:peer};
 }catch(e){
  await db.query('ROLLBACK');throw e;
 }finally{db.release()}
}

// Only send encrypted envelopes the browser hasn't opened. Limit each batch
// so scrolling through older pages cannot cause a large repeating download.
export async function reactionPage(pool,actor,peer,ids,device,known){
 if(known==null||!ids.length)return [];
 if(!Array.isArray(known)||known.length>1224||!known.every(validId))throw fail('Invalid reactions.');
 const {rows}=await pool.query(`WITH available AS (
  SELECT r.message_id AS id,r.id AS revision,r.actor=$1 AS mine,
   r.id=ANY($5::bigint[]) AS cached,
   row_number() OVER (PARTITION BY r.id=ANY($5::bigint[]) ORDER BY r.message_id DESC,r.id) AS n
  FROM bc_dm_reactions r JOIN private_test_messages m ON m.id=r.message_id
  WHERE r.message_id=ANY($3::bigint[]) AND ${visible}
 )
 SELECT v.id,v.revision,v.mine,
  CASE WHEN c.ciphertext IS NULL THEN r.ciphertext END AS payload,r.session_sender AS "sessionSender",
  c.reaction_id IS NOT NULL AS synced, CASE WHEN r.id IS NOT NULL THEN c.ciphertext END AS copy
 FROM available v LEFT JOIN bc_dm_reactions r ON r.id=v.revision AND NOT v.cached AND v.n<=64
 LEFT JOIN bc_dm_reaction_copies c ON c.reaction_id=v.revision AND c.account_id=$1 AND c.device_key=$4`,
 [actor,peer,ids,device,known]);
 return rows;
}

// This path is reachable only through an existing, explicitly approved
// history transfer. Copies follow their precise revision through deletion.
export async function transferReactions(pool,b,grant,params,validEncrypted){
 const source=`FROM bc_dm_reactions r JOIN private_test_messages m ON m.id=r.message_id
  JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END
  JOIN bc_message_devices d ON ${grant}`;
 const eligible=`(m.sender=$1 OR m.recipient=$1) AND m.hidden_by IS DISTINCT FROM $1
  AND ${currentMessageM} AND NOT bc_blocked(m.sender,m.recipient) AND a.suspended_at IS NULL
  AND r.created_at<=d.linked_at`;
 if(b.action==='history_batch'){
  if(b.before!=null&&!validId(b.before))throw fail('Invalid reaction page.');
  const {rows}=await pool.query(`SELECT r.id,r.message_id AS parent,r.actor AS sender,
   CASE WHEN r.actor=m.sender THEN m.recipient ELSE m.sender END AS recipient,
   r.ciphertext AS payload,r.session_sender AS "sessionSender",a.id AS peer,
   a.message_key AS key,bc_dm_keys(a.id,$1) AS linked
   ${source} WHERE ${eligible} AND ($4::bigint IS NULL OR r.id<$4)
   AND NOT EXISTS(SELECT 1 FROM bc_dm_reaction_copies c WHERE c.reaction_id=r.id AND c.account_id=$1 AND c.device_key=$2)
   ORDER BY r.id DESC LIMIT 40`,[...params,b.before??null]);
  return {rows};
 }
 if(b.action!=='history_store'||!Array.isArray(b.copies)||!b.copies.length||b.copies.length>40||
  !b.copies.every(c=>validId(c?.id)&&validEncrypted(c.box)&&Buffer.byteLength(c.box)<=512))throw fail('Invalid reaction copies.');
 const saved=await pool.query(`WITH allowed AS MATERIALIZED (
  SELECT r.id,x.box ${source} JOIN jsonb_to_recordset($4::jsonb) AS x(id bigint,box text) ON x.id=r.id
  WHERE ${eligible} ORDER BY m.id FOR SHARE OF m
 ) INSERT INTO bc_dm_reaction_copies(reaction_id,account_id,device_key,ciphertext)
  SELECT id,$1,$2,box FROM allowed ON CONFLICT DO NOTHING`,[...params,JSON.stringify(b.copies)]);
 return {saved:saved.rowCount};
}

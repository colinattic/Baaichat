import {withMediaQuota} from './media-quota.mjs';

// A null version covers legacy messages, files, calls and voice notes. Only
// new text sends opt in, without disclosing any message text to the service.
export async function initializeMessageEdits(pool){
 await pool.query(`ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS
  edit_version integer CHECK (edit_version IS NULL OR edit_version>=0)`);
}
const fail=(message,status=400)=>Object.assign(Error(message),{status});
export async function editMessage(pool,actor,peer,b,keys){
 if(actor!==b.senderId||peer!==b.recipientId)throw fail('Reload this conversation.',409);
 if(typeof b.id!=='string'||!/^[1-9][0-9]{0,18}$/.test(b.id)||BigInt(b.id)>9223372036854775807n||
   !Number.isInteger(b.expected)||b.expected<0||b.expected>=2147483647||
   b.storyId!=null||typeof b.encrypted!=='string'||!b.encrypted||Buffer.byteLength(b.encrypted)>28672)
  throw fail('Invalid message edit.');
 // The send endpoint already validated the encrypted envelope and roster.
 // Recheck permissions at write time, after locking the message. The clock
 // is checked again after the lock so a slow request cannot extend the window.
 return withMediaQuota(pool,actor,Buffer.byteLength(b.encrypted),async db=>{
  const {rows:[original]}=await db.query(`SELECT edit_version FROM private_test_messages
   WHERE id=$3 AND sender=$1 AND recipient=$2 AND hidden_by IS DISTINCT FROM $1
    AND kind='text' AND retained AND encrypted_payload IS NOT NULL AND edit_version IS NOT NULL
    AND NOT bc_blocked($1,$2) FOR UPDATE`,[actor,peer,b.id]);
  if(!original)throw fail('Message unavailable for editing.',404);
  if(original.edit_version!==b.expected)throw fail('This message changed on another device. Reopen it to edit the latest text.',409);
  const {rows:[permissions]}=await db.query(`SELECT
   created_at <= clock_timestamp() AND created_at+interval '15 minutes'>clock_timestamp() AS timely,
   bc_can_contact($1,$2,'dm') AND bc_dm_keys($1,$2)=$4::text[] AND bc_dm_keys($2,$1)=$5::text[]
   AND (($6::text IS NULL AND ($7=(SELECT message_key FROM accounts WHERE id=$1) OR $7=ANY(bc_linked_keys($1))))
    OR ($6 IS NOT NULL AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=$6 AND account_id=$1
     AND expires_at>clock_timestamp() AND dm_browser_key=$7)
     AND NOT EXISTS(SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$7))) AS allowed
   FROM private_test_messages WHERE id=$3`,[actor,peer,b.id,keys.direct,keys.theirs,keys.sessionHash,b.senderKey]);
  if(!permissions.timely)throw fail('The 15-minute editing window has closed.',410);
  if(!permissions.allowed)throw fail('Can’t edit this message. Refresh the conversation.',403);
  const {rows:[message]}=await db.query(`UPDATE private_test_messages
   SET encrypted_payload=$2,dm_session_sender=$3,edit_version=edit_version+1
   WHERE id=$1 AND created_at+interval '15 minutes'>clock_timestamp()
   RETURNING id,edit_version,created_at`,[b.id,b.encrypted,keys.sessionHash?b.senderKey:null]);
  if(!message)throw fail('The 15-minute editing window has closed.',410);
  // Updated envelopes already cover approved devices. A concurrent history
  // transfer must match the new revision before it may store another copy.
  await db.query('DELETE FROM bc_dm_history_copies WHERE message_id=$1',[b.id]);
  return {message};
 },b.id);
}

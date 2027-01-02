import {currentMessageM} from './message-retention.mjs';

const fail=(message,status=400)=>Object.assign(Error(message),{status});
const idOK=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;

// Read small encrypted envelopes in batches. The browser supplies IDs, never
// a query. Scope both the originals and linked copies to this account and chat.
export async function textBatch(pool,actor,peer,{accountId,ids,device}){
 if(actor!==accountId)throw fail('Reload Messages for the current account.',409);
 if(actor===peer||!Array.isArray(ids)||!ids.length||ids.length>24||
    !ids.every(idOK)||new Set(ids).size!==ids.length||
    typeof device!=='string'||!device.length||device.length>200)throw fail('Invalid chat page.');
 const {rows}=await pool.query(`SELECT m.id,m.edit_version,
   CASE WHEN c.ciphertext IS NULL THEN m.encrypted_payload END AS payload,
   c.ciphertext AS "historyCopy",m.dm_session_sender AS "sessionSender"
  FROM private_test_messages m
  LEFT JOIN bc_dm_history_copies c ON c.message_id=m.id AND c.account_id=$1 AND c.device_key=$4
  WHERE m.id=ANY($3::bigint[]) AND ((m.sender=$1 AND m.recipient=$2) OR (m.sender=$2 AND m.recipient=$1))
   AND m.hidden_by IS DISTINCT FROM $1 AND m.kind='text' AND ${currentMessageM}
   AND NOT bc_blocked($1,$2)
   AND NOT EXISTS(SELECT 1 FROM accounts a WHERE a.id IN ($1,$2) AND a.suspended_at IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM bc_dm_removed WHERE account_id=$1 AND device_key=$4)
   AND octet_length(m.encrypted_payload)<=32768
   AND (c.ciphertext IS NULL OR octet_length(c.ciphertext)<=32832)`,[actor,peer,ids,device]);
 return {envelopes:rows};
}

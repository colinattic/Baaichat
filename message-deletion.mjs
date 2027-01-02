import {currentMessage} from './message-retention.mjs';
// A direct message has just two participants. Once both hide it, the row
// and all linked-device history copies can be removed together.
export async function initializeMessageDeletion(pool){
 await pool.query(`ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS
  hidden_by uuid CHECK (hidden_by IS NULL OR hidden_by IN (sender,recipient))`);
}

const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
export async function deleteMessage(pool,actor,peer,{id,scope,accountId}){
 if(accountId!==actor)throw fail('Reload Messages for the current account.',409);
 if(!validId(id)||!['me','everyone'].includes(scope))throw fail('Choose a message and who to delete it for.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const {rows:[message]}=await db.query(`SELECT sender,hidden_by FROM private_test_messages
   WHERE id=$1 AND ((sender=$2 AND recipient=$3) OR (sender=$3 AND recipient=$2))
    AND hidden_by IS DISTINCT FROM $2 AND NOT bc_blocked(sender,recipient)
    AND ${currentMessage} FOR UPDATE`,[id,actor,peer]);
  if(!message)throw fail('Message unavailable.',404);
  if(scope==='everyone'&&message.sender!==actor)throw fail('Only the sender can delete for everyone.',403);
  if(scope==='everyone'||message.hidden_by){
   await db.query('DELETE FROM private_test_messages WHERE id=$1',[id]);
  }else{
   await db.query('UPDATE private_test_messages SET hidden_by=$2 WHERE id=$1',[id,actor]);
   await db.query('DELETE FROM bc_dm_reactions WHERE message_id=$1 AND actor=$2',[id,actor]);
   await db.query(`DELETE FROM bc_dm_reaction_copies c USING bc_dm_reactions r
    WHERE c.reaction_id=r.id AND r.message_id=$1 AND c.account_id=$2`,[id,actor]);
   await db.query('DELETE FROM bc_dm_history_copies WHERE message_id=$1 AND account_id=$2',[id,actor]);
  }
  await db.query('COMMIT');
  return {ok:true,notify:scope==='everyone'?peer:null};
 }catch(error){
  await db.query('ROLLBACK');
  throw error;
 }finally{db.release()}
}

// Reconcile older pages without retransmitting message bodies or disclosing
// whether an unrelated ID exists. The caller supplies only IDs it already has.
export async function missingMessages(pool,actor,peer,known,changes=[]){
 if(known==null)return [];
 if(!Array.isArray(known)||known.length>512||!known.every(validId))throw fail('Invalid history IDs.');
 if(!known.length)return [];
 const {rows}=await pool.query(`SELECT id,edit_version FROM private_test_messages
  WHERE id=ANY($3::bigint[]) AND ((sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1))
   AND hidden_by IS DISTINCT FROM $1 AND NOT bc_blocked(sender,recipient)
   AND ${currentMessage}`,[actor,peer,known]);
 for(const row of rows)if(row.edit_version>0)changes.push(row);
 const visible=new Set(rows.map(m=>m.id));
 return known.filter(id=>!visible.has(id));
}

import {currentMessage} from './message-retention.mjs';
// Serialize large encrypted writes so concurrent uploads cannot exceed preview storage limits.
export async function withMediaQuota(pool,sender,size,write,replaceId=null){
 if(size<=9000&&!replaceId)return write(pool);
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  if(size>9000){
   await c.query('SELECT pg_advisory_xact_lock(72391052)');
   const {rows:[usage]}=await c.query(`SELECT
    COALESCE(sum(n),0) AS total,COALESCE(sum(n) FILTER(WHERE sender=$1),0) AS own FROM (
    SELECT sender,octet_length(encrypted_payload) AS n FROM private_test_messages
     WHERE ${currentMessage} AND octet_length(encrypted_payload)>9000 AND id IS DISTINCT FROM $2::bigint
    UNION ALL SELECT sender,octet_length(envelopes::text) FROM bc_group_text
     WHERE created_at>=now()-interval '7 days' AND octet_length(envelopes::text)>9000
    ) usage`,[sender,replaceId]);
   if(Number(usage.own)+size>18000000||Number(usage.total)+size>64000000)
    throw Object.assign(Error('File and voice storage is full. Deleting a file or voice message for everyone can free space.'),{status:429});
  }
  const result=await write(c);
  await c.query('COMMIT');return result;
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}

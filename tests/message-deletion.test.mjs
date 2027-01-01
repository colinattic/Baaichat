import {initializeMessageRetention,pruneTestMessages,currentMessage,messageExpiry} from '../message-retention.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {initializeMessageDeletion,deleteMessage,missingMessages} from '../message-deletion.mjs';
import {initHistoryCopies,initMessageDevices,historyTransfer} from '../message-devices.mjs';

test('deletion rejects malformed identifiers, ambiguous scope and stale accounts before accessing the database',async()=>{
 for(const id of [0,1,'','0','003','2.1','1e2','9223372036854775808',[],{}]){
  await assert.rejects(deleteMessage(null,'a','b',{accountId:'a',id,scope:'me'}),{status:400});
 }
 for(const scope of [null,undefined,1,'both','all',['everyone']]){
  await assert.rejects(deleteMessage(null,'a','b',{accountId:'a',id:'2',scope}),{status:400});
 }
 await assert.rejects(deleteMessage(null,'a','b',{accountId:'b',id:'1',scope:'me'}),{status:409});
 await assert.rejects(missingMessages(null,'a','b',Array(513).fill('1')),{status:400});
 assert.deepEqual(await missingMessages(null,'a','b'),[]);
});

// Set DM_TEST_DATABASE_URL only for a disposable PostgreSQL database. All
// objects are created in a random schema, including device and message tables.
const connectionString=process.env.DM_TEST_DATABASE_URL;
test('deletion protects other accounts, removes synced copies, and survives concurrent requests',{skip:!connectionString},async()=>{
 const schema='test_dm_'+randomUUID().replaceAll('-','');
 const db=new pg.Pool({connectionString,options:'-c search_path='+schema});
 const a=randomUUID(),b=randomUUID(),c=randomUUID();
 const ticket='ab'.repeat(32),hash=createHash('sha256').update(ticket).digest('hex');
 const add=async()=> (await db.query(`INSERT INTO private_test_messages(sender,recipient,encrypted_payload)
  VALUES($1,$2,'encrypted') RETURNING id`,[a,b])).rows[0].id;
 const remove=(actor,peer,id,scope)=>deleteMessage(db,actor,peer,{id,scope,accountId:actor});
 const sync=(actor,action,copies)=>historyTransfer(db,{id:actor},{key:'device',ticket,action,copies},()=>true);
 const store=(actor,id)=>sync(actor,'history_store',[{id,box:'copy'}]);
 const copies=async id=> (await db.query('SELECT account_id FROM bc_dm_history_copies WHERE message_id=$1',[id])).rows.map(x=>x.account_id);
 const absent=async id=>assert.equal((await db.query('SELECT 1 FROM private_test_messages WHERE id=$1',[id])).rowCount,0);
 try{
  await db.query(`CREATE SCHEMA ${schema};
   CREATE TABLE accounts(id uuid PRIMARY KEY,suspended_at timestamptz,message_key text);
   CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,encrypted_payload text,
    dm_session_sender text, created_at timestamptz DEFAULT now());
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
   CREATE FUNCTION bc_dm_keys(uuid,uuid) RETURNS text[] LANGUAGE sql AS $$SELECT '{}'::text[]$$;`);
  await db.query('INSERT INTO accounts(id) VALUES($1),($2),($3)',[a,b,c]);
  const id=await add(),legacy=await add();
  await initializeMessageRetention(db);
  await initializeMessageDeletion(db);
  await initializeMessageDeletion(db);
  await initMessageDevices(db);
  await initHistoryCopies(db);
  await db.query(`INSERT INTO bc_message_devices(account_id,device_key,label,linked_at,sync_hash,sync_until)
   SELECT id,'device','Test phone',now()+interval '1 minute',$1,now()+interval '1 hour' FROM accounts`,[hash]);
  assert.deepEqual((await sync(b,'history_batch')).rows.map(x=>x.id),[legacy,id]);
  assert.equal((await store(a,id)).saved,1);
  assert.equal((await store(b,id)).saved,1);
  await assert.rejects(remove(c,b,id,'me'),{status:404});
  await assert.rejects(remove(a,c,id,'everyone'),{status:404});
  await assert.rejects(remove(b,a,id,'everyone'),{status:403});
  assert.equal((await copies(id)).length,2);
  assert.equal((await remove(b,a,id,'me')).notify,null);
  assert.deepEqual(await missingMessages(db,b,a,[id]),[id]);
  assert.deepEqual(await missingMessages(db,a,b,[id]),[]);
  assert.deepEqual(await copies(id),[a]);
  assert.equal((await store(b,id)).saved,0);
  assert.deepEqual((await sync(b,'history_batch')).rows.map(x=>x.id),[legacy]);
  await assert.rejects(remove(b,a,id,'me'),{status:404});
  await remove(a,b,id,'me');
  await absent(id);
  assert.deepEqual(await copies(id),[]);
  const second=await add();
  await store(b,second);
  assert.equal((await remove(a,b,second,'everyone')).notify,b);
  assert.deepEqual(await copies(second),[]);
  await absent(second);
  const third=await add();
  await Promise.all([remove(a,b,third,'me'),remove(b,a,third,'me')]);
  await absent(third);
  const fourth=await add();
  await Promise.all([store(a,fourth),remove(a,b,fourth,'me')]);
  assert.deepEqual(await copies(fourth),[]);
  assert.deepEqual(await missingMessages(db,b,a,[fourth]),[]);
  // A pre-migration message and a later message can be the same age but have
  // different deadlines. Re-initialization must never reclassify either one.
  const recent=await add();
  const kept=(await db.query(`INSERT INTO private_test_messages(sender,recipient,encrypted_payload,retained)
    VALUES($1,$2,'encrypted',true) RETURNING id`,[a,b])).rows[0].id;
  assert.equal((await store(b,legacy)).saved,1);
  await db.query("UPDATE private_test_messages SET created_at=now()-interval '60 days' WHERE id=ANY($1::bigint[])",[[legacy,kept]]);
  await initializeMessageRetention(db);
  const visible=await db.query(`SELECT id, ${messageExpiry} AS expiry FROM private_test_messages
    WHERE id=ANY($1::bigint[]) AND ${currentMessage} ORDER BY id`,[[legacy,recent,kept]]);
  assert.deepEqual(visible.rows.map(m=>m.id),[recent,kept]);
  assert(visible.rows[0].expiry instanceof Date);
  assert.equal(visible.rows[1].expiry,null);
  assert.deepEqual(await missingMessages(db,b,a,[legacy,kept]),[legacy]);
  const batch=(await sync(a,'history_batch')).rows.map(m=>m.id);
  assert(batch.includes(kept)&&!batch.includes(legacy));
  assert.equal((await store(a,legacy)).saved,0);
  assert.equal((await store(b,kept)).saved,1);
  await assert.rejects(remove(a,b,legacy,'everyone'),{status:404});
  assert.equal((await pruneTestMessages(db)).rowCount,1);
  assert.equal((await pruneTestMessages(db)).rowCount,0);
  await absent(legacy);
  assert.deepEqual(await copies(legacy),[]);
  assert.deepEqual(await copies(kept),[b]);
  await remove(b,a,kept,'me');
  assert.deepEqual(await copies(kept),[]);
  assert.deepEqual(await missingMessages(db,a,b,[kept]),[]);
  assert.deepEqual(await missingMessages(db,b,a,[kept]),[kept]);
  await remove(a,b,kept,'everyone');
  await absent(kept);
 }finally{
  try{await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await db.end()}
 }
});

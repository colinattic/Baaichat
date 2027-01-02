import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import pg from 'pg';
import {editMessage} from '../message-edits.mjs';
import {initializeMessageRetention} from '../message-retention.mjs';
import {initializeMessageDeletion,deleteMessage,missingMessages} from '../message-deletion.mjs';
import {initHistoryCopies,initMessageDevices,historyTransfer} from '../message-devices.mjs';

test('edits reject stale accounts, oversized submissions and malformed IDs or revisions before any writes',async()=>{
 const b={senderId:'a',recipientId:'b',id:'1',expected:0,encrypted:'example'};
 await assert.rejects(editMessage(null,'b','a',b),{status:409});
 for(const id of [null,'0',false,1,'-1','03','1.1','9223372036854775808',{}])
  await assert.rejects(editMessage(null,'a','b',{...b,id}),{status:400});
 for(const expected of [null,'1',-1,0.2,2147483647,Infinity,false,{}])
  await assert.rejects(editMessage(null,'a','b',{...b,expected}),{status:400});
 for(const encrypted of [null,'','a'.repeat(28673)])
  await assert.rejects(editMessage(null,'a','b',{...b,encrypted}),{status:400});
});

test('the encrypted edit must belong to the correct message and version',()=>{
 const s=readFileSync(new URL('../messages.js',import.meta.url),'utf8'),ctx={};
 vm.runInNewContext(s.slice(s.indexOf('function validateRevision('),s.indexOf('async function readDirect(')),ctx);
 const value={type:'text',text:'updated',edit:{id:'92',version:1}};
 ctx.validateRevision(value,'92',1);
 ctx.validateRevision({type:'text',text:'original'},'92',0);
 for(const [id,v] of [['91',1],['92',2],['92',0]])assert.throws(()=>ctx.validateRevision(value,id,v));
 assert.throws(()=>ctx.validateRevision({type:'text'},'92',1));
});

const connectionString=process.env.DM_TEST_DATABASE_URL;
test('edits preserve delivery, replies and reactions, invalidate stale sync, and enforce privacy and time limits', {skip:!connectionString},async()=>{
 const schema='test_edit_'+randomUUID().replaceAll('-','');
 const db=new pg.Pool({connectionString,options:'-c search_path='+schema});
 const a=randomUUID(),b=randomUUID(),c=randomUUID();
 const ticket='ac'.repeat(32),proof=createHash('sha256').update(ticket).digest('hex');
 try{
  await db.query(`CREATE SCHEMA ${schema};
   CREATE TABLE accounts(id uuid PRIMARY KEY,message_key text,suspended_at timestamptz);
   CREATE TABLE sessions(token_hash text,account_id uuid,expires_at timestamptz,dm_browser_key text);
   CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,created_at timestamptz DEFAULT now(),
    read_at timestamptz DEFAULT now(),encrypted_payload text,dm_session_sender text,kind text DEFAULT 'text');
   CREATE TABLE bc_group_text(sender uuid,envelopes jsonb,created_at timestamptz);
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
   CREATE FUNCTION bc_dm_keys(uuid,uuid) RETURNS text[] LANGUAGE sql AS $$SELECT '{}'::text[]$$;
   CREATE FUNCTION bc_can_contact(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;`);
  await initMessageDevices(db);await initializeMessageRetention(db);await initializeMessageDeletion(db);
  await initHistoryCopies(db);await initHistoryCopies(db);
  await db.query("INSERT INTO accounts VALUES($1,'primary'),($2,'primary'),($3,'primary')",[a,b,c]);
  const {rows:[original]}=await db.query(`INSERT INTO private_test_messages(sender,recipient,encrypted_payload,retained,edit_version)
   VALUES($1,$2,'encrypted',true,0) RETURNING *`,[a,b]);
  const id=original.id;
  await db.query("INSERT INTO bc_dm_reactions(message_id,actor,ciphertext) VALUES($1,$2,'reaction')",[id,b]);
  await db.query(`INSERT INTO bc_message_devices(account_id,device_key,label,linked_at,sync_hash,sync_until)
   VALUES($1,'linked','Phone',now(),$2,now()+interval '10 minutes')`,[b,proof]);
  const save=version=>historyTransfer(db,{id:b},{action:'history_store',ticket,key:'linked',copies:[{id,box:'copy',version}]},()=>true);
  assert.equal((await save(0)).saved,1);
  const edit=(senderId=a,recipientId=b,expected=0,encrypted='edited')=>editMessage(db,senderId,recipientId,
   {id,senderId,recipientId,expected,encrypted,senderKey:'primary'},{direct:[],theirs:[],sessionHash:null});
  await assert.rejects(edit(b,a),{status:404});
  await assert.rejects(edit(a,c),{status:404});
  await assert.rejects(edit(c,b),{status:404});
  const simultaneous=await Promise.allSettled([edit(),edit()]);
  assert.equal(simultaneous.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(simultaneous.find(r=>r.status==='rejected').reason.status,409);
  assert.equal((await db.query('SELECT 1 FROM bc_dm_history_copies')).rowCount,0);
  assert.equal((await save(0)).saved,0);
  assert.equal((await save(undefined)).saved,0);
  assert.equal((await save(1)).saved,1);
  await edit(a,b,1,'x'.repeat(9010));
  assert.equal((await db.query('SELECT 1 FROM bc_dm_reactions')).rowCount,1);
  const {rows:[after]}=await db.query('SELECT * FROM private_test_messages WHERE id=$1',[id]);
  assert.equal(after.edit_version,2);
  assert.deepEqual(after.read_at,original.read_at);assert.deepEqual(after.created_at,original.created_at);
  const edits=[];assert.deepEqual(await missingMessages(db,a,b,[id],edits),[]);
  assert.deepEqual(edits,[{id,edit_version:2}]);
  await db.query("UPDATE private_test_messages SET created_at=clock_timestamp()-interval '15 minutes'");
  await assert.rejects(edit(a,b,2),{status:410});
  await db.query("UPDATE private_test_messages SET created_at=now(),edit_version=NULL");
  await assert.rejects(edit(),{status:404});
  await db.query('UPDATE private_test_messages SET edit_version=2');
  await db.query('CREATE OR REPLACE FUNCTION bc_can_contact(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$');
  await assert.rejects(edit(a,b,2),{status:403});
  await db.query('CREATE OR REPLACE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$');
  await assert.rejects(edit(a,b,2),{status:404});
  await db.query('CREATE OR REPLACE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$');
  await deleteMessage(db,a,b,{id,accountId:a,scope:'me'});
  await assert.rejects(edit(a,b,2),{status:404});
 }finally{
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await db.end();
 }
});

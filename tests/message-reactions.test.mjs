import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import pg from 'pg';
import {initializeMessageRetention} from '../message-retention.mjs';
import {initializeMessageDeletion,deleteMessage} from '../message-deletion.mjs';
import {initHistoryCopies,initMessageDevices} from '../message-devices.mjs';
import {setReaction,reactionPage} from '../message-reactions.mjs';

test('reaction values are six fixed choices with a separate context per message and author',()=>{
 const source=readFileSync(new URL('../messages.js',import.meta.url),'utf8');
 const helpers={};
 vm.runInNewContext(source.slice(source.indexOf('const reactionChoices='),source.indexOf('const reactions=')),helpers);
 for(let index=0;index<6;index++)assert.equal(helpers.reactionIndex({type:'reaction',index}),index);
 for(const index of [-1,6,3.1,null,'2','__proto__',{}])assert.throws(()=>helpers.reactionIndex({type:'reaction',index}));
 assert.throws(()=>helpers.reactionIndex({type:'text',index:1}));
 assert.notEqual(helpers.reactionSender('12','a'),helpers.reactionSender('21','a'));
 assert.notEqual(helpers.reactionSender('12','a'),helpers.reactionSender('12','b'));
});
test('invalid reaction IDs, mismatched accounts and oversized envelopes are rejected before writes',async()=>{
 const b={senderId:'s',recipientId:'r',id:'1',expected:null,encrypted:'box'};
 for(const invalid of [0,'0',-1,'01','9223372036854775808','1.0',{},[]]){
  for(const key of ['id','expected'])await assert.rejects(setReaction(null,'s','r',{...b,[key]:invalid},{}),{status:400});
 }
 await assert.rejects(setReaction(null,'r','s',b,{}),{status:409});
 await assert.rejects(setReaction(null,'s','r',{...b,encrypted:'x'.repeat(12289)},{}),{status:400});
 await assert.rejects(reactionPage(null,'s','r',['1'],null,['bad']),{status:400});
});

const connectionString=process.env.DM_TEST_DATABASE_URL;
test('reaction access, conflict resolution, rollback, device copies and deletion', {skip:!connectionString}, async()=>{
 const schema='test_rx_'+randomUUID().replaceAll('-','');
 const db=new pg.Pool({connectionString,options:'-c search_path='+schema});
 const a=randomUUID(),b=randomUUID(),stranger=randomUUID();
 const keys={direct:[],theirs:[],sessionHash:null};
 try{
  await db.query(`CREATE SCHEMA ${schema};
   CREATE TABLE accounts(id uuid PRIMARY KEY,message_key text);
   CREATE TABLE sessions(token_hash text, account_id uuid, expires_at timestamptz, dm_browser_key text);
   CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,created_at timestamptz DEFAULT now());
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
   CREATE FUNCTION bc_dm_keys(uuid,uuid) RETURNS text[] LANGUAGE sql AS $$SELECT '{}'::text[]$$;
   CREATE FUNCTION bc_can_contact(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;`);
  await initMessageDevices(db);await initializeMessageRetention(db);await initializeMessageDeletion(db);
  await initHistoryCopies(db);await initHistoryCopies(db);
  await db.query("INSERT INTO accounts VALUES($1,'primary'),($2,'primary'),($3,'primary')",[a,b,stranger]);
  const {rows:[{id}]}=await db.query('INSERT INTO private_test_messages(sender,recipient) VALUES($1,$2) RETURNING id',[a,b]);
  const react=(senderId,recipientId,expected=null,encrypted='box')=>setReaction(db,senderId,recipientId,
   {id,senderId,recipientId,expected,encrypted,senderKey:'primary'},keys);
  const read=(actor,peer,known=[])=>reactionPage(db,actor,peer,[id],'device',known);
  await assert.rejects(react(stranger,a),{status:404});
  const pending=await Promise.allSettled([react(a,b),react(a,b),react(b,a)]);
  assert.equal(pending.filter(p=>p.status==='fulfilled').length,2);
  assert.equal(pending.find(p=>p.status==='rejected').reason.status,409);
  const both=await read(a,b),own=both.find(x=>x.mine),other=both.find(x=>!x.mine);
  assert.equal(both.length,2);assert.equal(own.payload,'box');
  assert.deepEqual(await read(stranger,b),[]);
  assert((await read(a,b,[own.revision,other.revision])).every(x=>x.payload===null));
  await db.query(`INSERT INTO bc_message_devices(account_id,device_key,label,linked_at) VALUES($1,'device','phone',now())`,[a]);
  await db.query("INSERT INTO bc_dm_reaction_copies VALUES($1,$2,'device','sync')",[own.revision,a]);
  assert.equal((await read(a,b)).find(x=>x.mine).copy,'sync');
  assert((await read(b,a)).every(x=>x.copy===null));
  await db.query('CREATE OR REPLACE FUNCTION bc_can_contact(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT false$$');
  await assert.rejects(react(a,b,own.revision,'change'),{status:403});
  assert.equal((await read(a,b)).find(x=>x.mine).copy,'sync');
  await react(a,b,own.revision,null);
  assert.equal((await db.query('SELECT 1 FROM bc_dm_reaction_copies')).rowCount,0);
  await db.query('CREATE OR REPLACE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$');
  assert.deepEqual(await read(a,b),[]);
  await assert.rejects(react(a,b),{status:404});
  await db.query('CREATE OR REPLACE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$');
  await db.query("UPDATE private_test_messages SET created_at=now()-interval '8 days'");
  assert.deepEqual(await read(a,b),[]);await assert.rejects(react(a,b),{status:404});
  await db.query('UPDATE private_test_messages SET retained=true');
  assert.equal((await read(a,b)).length,1);
  await deleteMessage(db,b,a,{id,accountId:b,scope:'me'});
  assert.deepEqual(await read(a,b),[]);await assert.rejects(react(b,a),{status:404});
  await db.query('CREATE OR REPLACE FUNCTION bc_can_contact(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$SELECT true$$');
  await react(a,b);assert.deepEqual(await read(b,a),[]);
  await deleteMessage(db,a,b,{id,accountId:a,scope:'everyone'});
  assert.equal((await db.query('SELECT 1 FROM bc_dm_reactions')).rowCount,0);
 }finally{
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await db.end();
 }
});

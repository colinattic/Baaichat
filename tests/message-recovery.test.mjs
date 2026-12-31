import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {deleteDirect,initHistoryCopies} from '../message-devices.mjs';
const C=globalThis.BaaiCrypto;

test('Recovery key opens only the enrolled account and survives new browser storage',async()=>{
 const id=randomUUID(),owner=await C.generate(),peer=await C.generate();
 const backup=await C.createBackup(id,owner.publicKey);
 const restore=(account,primary,entry,code)=>C.openBackup(account,primary,entry,code);
 const {code,...stored}=backup;
 assert.equal(owner.privateKey.extractable,false);
 assert.ok(!JSON.stringify(stored).includes(code));
 const other=await C.createBackup(id,owner.publicKey);
 await assert.rejects(restore(id,owner.publicKey,stored,other.code));
 await assert.rejects(restore(randomUUID(),owner.publicKey,stored,code));
 await assert.rejects(restore(id,peer.publicKey,stored,code));
 await assert.rejects(restore(id,owner.publicKey,{...stored,key:other.key},code));
 const key=await restore(id,owner.publicKey,stored,code.toLowerCase().replaceAll('-',' '));
 assert.equal(key.privateKey.extractable,false);
 const value={type:'text',text:'recover me'};
 const sender={mine:[peer.publicKey],theirs:[owner.publicKey,key.publicKey]};
 const encrypted=await C.deliver(peer,sender,'sender',id,value);
 const recipient={mine:sender.theirs,theirs:sender.mine};
 assert.deepEqual(await C.receive(key,recipient,'sender',id,encrypted,false),value);
 const channel=await C.shared(owner,key.publicKey);
 const earlier=await C.seal(channel,'sync',id,value);
 assert.deepEqual(await C.open(await C.shared(key,owner.publicKey),'sync',id,earlier),value);
});

test('Individual deletion protects other participants and removes synced copies', {skip:!process.env.BC_DEVICES_TEST_DB},async()=>{
 const {Pool}=await import('pg');
 const pool=new Pool({connectionString:process.env.BC_DEVICES_TEST_DB,max:1});
 const schema='deletion_'+randomUUID().replaceAll('-','');
 const a=randomUUID(),b=randomUUID(),other=randomUUID();
 const remove=(account,id,scope)=>deleteDirect(pool,account,{id,scope});
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query('SET search_path TO '+schema);
  await pool.query(`CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,created_at timestamptz);
   CREATE TABLE bc_message_devices(account_id uuid,device_key text,PRIMARY KEY(account_id,device_key))`);
  await pool.query("INSERT INTO private_test_messages(sender,recipient,created_at) VALUES($1,$2,now()-interval '10 days')",[a,b]);
  await initHistoryCopies(pool);
  await pool.query("INSERT INTO private_test_messages(sender,recipient,created_at,retained) VALUES($1,$2,now()-interval '10 days',true)",[a,b]);
  await initHistoryCopies(pool);
  assert.deepEqual((await pool.query('SELECT retained FROM private_test_messages ORDER BY id')).rows,[{retained:false},{retained:true}]);
  await pool.query("INSERT INTO bc_message_devices VALUES ($1,'device'),($2,'device')",[a,b]);
  await pool.query("INSERT INTO bc_dm_history_copies VALUES ($1,'device',2,'copy'),($2,'device',2,'copy')",[a,b]);
  await assert.rejects(remove(other,'2','me'),{status:404});
  await assert.rejects(remove(b,'2','everyone'),{status:404});
  await assert.rejects(remove(a,'2','invalid'),{status:400});
  await remove(b,'2','me');
  assert.deepEqual((await pool.query('SELECT account_id FROM bc_dm_history_copies')).rows,[{account_id:a}]);
  await remove(a,'2','me');
  assert.equal((await pool.query('SELECT * FROM bc_dm_history_copies')).rowCount,0);
  await remove(a,'1','everyone');
  assert.equal((await pool.query('SELECT * FROM private_test_messages')).rowCount,0);
 }finally{
  await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
  await pool.end();
 }
});

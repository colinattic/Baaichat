import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {initHistoryCopies,historyTransfer,initMessageDevices,initDirectSessions,deviceAction,validDelivery} from '../message-devices.mjs';

const C=globalThis.BaaiCrypto;
const v1=box=>JSON.parse(box).v===1;
const value={type:'text',text:'hello'};

test('Existing one-browser messages stay readable only on the original browsers',async()=>{
 const [a,b,c]=await Promise.all([C.generate(),C.generate(),C.generate()]);
 const ctx={key:await C.shared(a,b.publicKey),mine:[a.publicKey],theirs:[b.publicKey]};
 const payload=await C.deliver(a,ctx,'a','b',value);
 assert.ok(validDelivery(payload,a.publicKey,[a.publicKey,b.publicKey],v1,true));
 assert.ok(!validDelivery(payload,a.publicKey,[a.publicKey,b.publicKey,c.publicKey],v1,false));
 assert.deepEqual(await C.receive(b,{key:await C.shared(b,a.publicKey)},'a','b',payload,false),value);
 await assert.rejects(C.receive({...c,primary:a.publicKey},ctx,'a','b',payload,true),/Earlier device/);
});

test('Direct conversations include all approved browsers, group copies only the intended member',async()=>{
 const [a,phone,b,laptop]=await Promise.all(Array.from({length:4},()=>C.generate()));
 const mine=[a.publicKey,phone.publicKey],theirs=[b.publicKey,laptop.publicKey];
 const outgoing={mine,theirs},incoming={mine:theirs,theirs:mine};
 const from=phone.publicKey;
 const payload=await C.deliver(phone,outgoing,'a','b',value);
 assert.ok(validDelivery(payload,from,[...theirs,...mine],v1,false));
 for(const browser of [a,phone,b,laptop]){
  const self=mine.includes(browser.publicKey);
  assert.deepEqual(await C.receive(browser,self?outgoing:incoming,'a','b',payload,self),value);
 }
 assert.ok(!validDelivery(payload,from,[...mine,b.publicKey],v1,false));
 assert.ok(!validDelivery(payload,a.publicKey,[...mine,...theirs],v1,false));
 await assert.rejects(C.receive(b,{...incoming,theirs:[a.publicKey]},'a','b',payload,false),/Unrecognized/);
 await assert.rejects(C.deliver(phone,{...outgoing,mine:[a.publicKey]},'a','b',value),/no longer linked/);
 await assert.rejects(C.deliver(a,{...outgoing,review:true},'a','b',value),/Verify/);
 const group=await C.deliver(phone,outgoing,'a','group:1:b',value,true);
 assert.ok(validDelivery(group,from,theirs,v1,false));
 assert.deepEqual(await C.receive(laptop,incoming,'a','group:1:b',group,false),value);
 await assert.rejects(C.receive(a,outgoing,'a','group:1:b',group,true),/Earlier device/);
});

test('Link and remove require the original browser, a live code and one-time approval',
 {skip:!process.env.BC_DEVICES_TEST_DB},async()=>{
 const {Pool}=await import('pg');
 const pool=new Pool({connectionString:process.env.BC_DEVICES_TEST_DB,max:1});
 const schema='test_devices_'+randomUUID().replaceAll('-','');
 const [a,b]=await Promise.all([C.generate(),C.generate()]);
 const actor={id:randomUUID()},other={id:randomUUID()},key=b.publicKey;
 const call=(action,data={},user=actor)=>deviceAction(pool,user,{action,...data},'Browser',k=>k===key);
 const proofFor=async(operation,data)=>{
  const r=await call('device_challenge',{operation,...data});
  const purpose='device:'+operation+':'+key;
  return C.open(await C.shared(a,r.ephemeral),purpose,actor.id,r.encrypted);
 };
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query('SET search_path TO '+schema);
  await pool.query('CREATE TABLE accounts(id uuid PRIMARY KEY,message_key text,suspended_at timestamptz)');
  await pool.query('INSERT INTO accounts(id,message_key) VALUES($1,$2),($3,$4)',[actor.id,a.publicKey,other.id,key]);
  await initMessageDevices(pool);
  await initMessageDevices(pool);
  const expired=await call('device_request',{key});
  await pool.query("UPDATE bc_message_devices SET expires_at=now()-interval '1 second'");
  await assert.rejects(call('device_challenge',{operation:'link',...expired}),/expired/);
  const fresh=await call('device_request',{key});
  await assert.rejects(call('device_challenge',{operation:'link',...fresh},other),/invalid/);
  const approval=await proofFor('link',fresh);
  await assert.rejects(call('device_confirm',{proof:'0'.repeat(64)}),/invalid/);
  assert.equal((await call('device_status')).devices.length,0);
  await call('device_confirm',approval);
  await assert.rejects(call('device_confirm',approval),/invalid/);
  assert.equal((await call('device_status')).devices[0].key,key);
  const removal=await proofFor('remove',{key});
  await call('device_confirm',removal);
  assert.equal((await call('device_status')).devices.length,0);
  await assert.rejects(call('device_challenge',{operation:'link',...fresh}),/invalid/);
 }finally{
  try{await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await pool.end()}
 }
});

test('Direct replies are scoped to the peer and end on expiry, removal or sign-out',
 {skip:!process.env.BC_DEVICES_TEST_DB},async()=>{
 const {Pool}=await import('pg');
 const pool=new Pool({connectionString:process.env.BC_DEVICES_TEST_DB,max:1});
 const schema='test_replies_'+randomUUID().replaceAll('-','');
 const a=randomUUID(),b=randomUUID(),c=randomUUID();
 const keys=async peer=>(await pool.query('SELECT bc_dm_keys($1,$2) AS keys',[a,peer])).rows[0].keys;
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query('SET search_path TO '+schema);
  await pool.query(`CREATE TABLE accounts(id uuid PRIMARY KEY,message_key text);
    CREATE TABLE sessions(token_hash varchar(64) PRIMARY KEY,account_id uuid,expires_at timestamptz)`);
  await initMessageDevices(pool);
  await initDirectSessions(pool);
  await initDirectSessions(pool);
  await pool.query('INSERT INTO accounts VALUES($1),($2),($3)',[a,b,c]);
  await pool.query("INSERT INTO sessions VALUES('s',$1,now()+interval '1 hour')",[a]);
  await pool.query("UPDATE sessions SET dm_browser_key='phone' WHERE token_hash='s'");
  assert.deepEqual(await keys(b),['phone']);
  assert.deepEqual(await keys(c),['phone']);
  await pool.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES('second',$1,now()+interval '1 hour')",[a]);
  assert.deepEqual(await keys(b),[]);
  await pool.query("INSERT INTO bc_dm_sessions VALUES('s',$1,'phone')",[b]);
  assert.deepEqual(await keys(b),['phone']);
  assert.deepEqual(await keys(c),[]);
  assert.deepEqual((await pool.query('SELECT bc_linked_keys($1) AS keys',[a])).rows[0].keys,[]);
  await pool.query("UPDATE sessions SET expires_at=now()-interval '1 minute'");
  assert.deepEqual(await keys(b),[]);
  await pool.query("UPDATE sessions SET expires_at=now()+interval '1 hour'");
  await pool.query("DELETE FROM sessions WHERE token_hash='second'");
  assert.deepEqual(await keys(c),['phone']);
  await pool.query("INSERT INTO bc_dm_removed VALUES($1,'phone')",[a]);
  assert.deepEqual(await keys(c),[]);
  assert.deepEqual(await keys(b),[]);
  await pool.query('DELETE FROM sessions');
  assert.equal((await pool.query('SELECT * FROM bc_dm_sessions')).rowCount,0);
 }finally{
  try{await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await pool.end()}
 }
});

test('History approval is restricted to one device and the original seven-day retention window',
 {skip:!process.env.BC_DEVICES_TEST_DB},async()=>{
 const {Pool}=await import('pg');
 const pool=new Pool({connectionString:process.env.BC_DEVICES_TEST_DB,max:1});
 const schema='history_'+randomUUID().replaceAll('-','');
 const [a,b,peer]=await Promise.all([C.generate(),C.generate(),C.generate()]);
 const actor={id:randomUUID()},other={id:randomUUID()},key=b.publicKey;
 const call=(action,data={})=>deviceAction(pool,actor,{action,...data},'Browser',k=>k===key);
 const confirm=async(operation,extra={})=>{
  const r=await call('device_challenge',{operation,key,...extra});
  const {proof}=await C.open(await C.shared(a,r.ephemeral),'device:'+operation+':'+key,actor.id,r.encrypted);
  return call('device_confirm',{proof,includeHistory:true});
 };
 try{
  await pool.query('CREATE SCHEMA '+schema);
  await pool.query('SET search_path TO '+schema);
  await pool.query(`CREATE TABLE accounts(id uuid PRIMARY KEY,message_key text,suspended_at timestamptz);
   CREATE TABLE sessions(token_hash varchar(64) PRIMARY KEY,account_id uuid,expires_at timestamptz);
   CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,
     encrypted_payload text,dm_session_sender text,created_at timestamptz);
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean AS $$ SELECT false $$ LANGUAGE sql`);
  await pool.query('INSERT INTO accounts(id,message_key) VALUES($1,$2),($3,$4)',[actor.id,a.publicKey,other.id,peer.publicKey]);
  await initMessageDevices(pool);
  await initDirectSessions(pool);
  await initHistoryCopies(pool);
  await initHistoryCopies(pool);
  const payload=await C.seal(await C.shared(a,peer.publicKey),actor.id,other.id,value);
  await pool.query(`INSERT INTO private_test_messages(sender,recipient,encrypted_payload,created_at)
   VALUES($1,$2,$3,now()-interval '1 day'),($1,$2,$3,now()-interval '8 days'),($2,$2,$3,now()-interval '1 day')`,[actor.id,other.id,payload]);
  const grant=await confirm('link',await call('device_request',{key}));
  const request={action:'history_batch',ticket:grant.ticket,key};
  const transfer=(params={},user=actor)=>historyTransfer(pool,user,{...request,...params},v1);
  await assert.rejects(transfer({},other),/expired/);
  await assert.rejects(transfer({key:peer.publicKey}),/expired/);
  assert.deepEqual((await transfer()).rows.map(r=>r.id),['1']);
  const box=await C.seal(await C.shared(a,key),'history','target',value);
  const write={action:'history_store',copies:['1','2','3'].map(id=>({id,box}))};
  assert.equal((await transfer(write)).saved,1);
  assert.equal((await transfer(write)).saved,0);
  assert.equal((await transfer()).rows.length,0);
  const renewed=await confirm('sync');
  await assert.rejects(transfer(),/expired/);
  request.ticket=renewed.ticket;
  assert.equal((await transfer()).rows.length,0);
  await confirm('remove');
  assert.equal((await pool.query('SELECT * FROM bc_dm_history_copies')).rowCount,0);
  await assert.rejects(transfer(write),/expired/);
 }finally{
  try{await pool.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await pool.end()}
 }
});

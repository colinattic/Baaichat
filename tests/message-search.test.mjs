import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import pg from 'pg';
import {textBatch} from '../message-text-batch.mjs';

const source=readFileSync(new URL('../messages.js',import.meta.url),'utf8');
const helpers={};
vm.runInNewContext(source.slice(source.indexOf('function searchableNode('),source.indexOf('const chatSearch=')),helpers);

test('chat search matches literal text, punctuation and emoji without treating user words as a pattern',()=>{
 for(const term of ['[5:30]','coffee','(a+)+','🌊','சரி','\\d','a.b','{x}','$1']){
  assert(helpers.literalSearch(' '+term+' ').test('Before '+term.toUpperCase()+' after'));
 }
 assert.equal(helpers.literalSearch('a.b').test('acb'),false);
 assert.equal(helpers.literalSearch('  '),null);
});

test('chat search uses the original readable text alone, never quotes, edit labels, file cards or hidden content',()=>{
 const body={nodeType:3,data:'Direct text'};
 const row={_message:{kind:'text'},dataset:{encrypted:'true'},querySelector:()=>({childNodes:[{nodeType:1},body,{nodeType:1}]})};
 assert.equal(helpers.searchableNode(row),null);
 row.dataset.decoded='true';assert.equal(helpers.searchableNode(row),null);
 row.dataset.text='true';assert.equal(helpers.searchableNode(row),body);
 row._message.expires_at='2000-01-01T00:00:00Z';assert.equal(helpers.searchableNode(row),null);
 row._message={kind:'call'};assert.equal(helpers.searchableNode(row),null);
 row._message={kind:'text'};row.dataset={};assert.equal(helpers.searchableNode(row),body);
});

test('batch enforces account, device, ID and page bounds before reading any data',async()=>{
 const good={ids:['1'],device:'test',accountId:'owner'};
 for(const ids of [[],['1','1'],['0'],['001'],[1],['9223372036854775808'],Array.from({length:25},(_,i)=>String(i+1))])
  await assert.rejects(textBatch(null,'owner','peer',{...good,ids}),{status:400});
 await assert.rejects(textBatch(null,'owner','peer',{...good,accountId:'other'}),{status:409});
 await assert.rejects(textBatch(null,'owner','peer',{...good,device:''}),{status:400});
 await assert.rejects(textBatch(null,'owner','owner',good),{status:400});
});

const connectionString=process.env.DM_TEST_DATABASE_URL;
test('chat batch reads only visible envelopes for this pair and appropriate copies without marking them read',{skip:!connectionString},async()=>{
 const schema='test_search_'+randomUUID().replaceAll('-','');
 const db=new pg.Pool({connectionString,options:'-c search_path='+schema});
 const [a,b,c]=Array.from({length:3},()=>randomUUID());
 try{
  await db.query(`CREATE SCHEMA ${schema};
   CREATE TABLE accounts(id uuid PRIMARY KEY,suspended_at timestamptz);
   CREATE TABLE private_test_messages(id bigint PRIMARY KEY,sender uuid,recipient uuid,kind text DEFAULT 'text',
    read_at timestamptz,hidden_by uuid,created_at timestamptz DEFAULT now(),retained boolean DEFAULT true,
    encrypted_payload text,dm_session_sender text,edit_version int DEFAULT 0);
   CREATE TABLE bc_dm_removed(account_id uuid,device_key text);
   CREATE TABLE bc_dm_history_copies(account_id uuid,device_key text,message_id bigint,ciphertext text);
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;`);
  await db.query('INSERT INTO accounts(id) VALUES($1),($2),($3)',[a,b,c]);
  await db.query(`INSERT INTO private_test_messages(id,sender,recipient,encrypted_payload,hidden_by)
   VALUES (1,$1,$2,'one',NULL),(2,$2,$1,'two',$2),(3,$1,$3,'wrong peer',NULL),(4,$3,$2,'other chat',NULL),
   (5,$2,$1,'hidden',$1),(6,$1,$2,'old',NULL),(7,$2,$1,repeat('x',32769),NULL),(8,$1,$2,NULL,NULL)`,[a,b,c]);
  await db.query("UPDATE private_test_messages SET retained=false,created_at=now()-interval '8 days' WHERE id=6");
  await db.query("INSERT INTO bc_dm_history_copies VALUES ($1,'linked',2,'mine'),($2,'linked',1,'other')",[a,b]);
  const ids=Array.from({length:8},(_,i)=>String(i+1));
  const page=async(device='linked')=>(await textBatch(db,a,b,{accountId:a,device,ids})).envelopes;
  const found=await page();
  assert.equal(found.length,2);
  assert.equal(found.find(m=>m.id==='1').payload,'one');
  assert.equal(found.find(m=>m.id==='2').historyCopy,'mine');
  assert.equal(found.find(m=>m.id==='2').payload,null);
  assert.equal((await page('different')).find(m=>m.id==='2').payload,'two');
  assert.equal((await db.query('SELECT id FROM private_test_messages WHERE read_at IS NOT NULL')).rowCount,0);
  await db.query("INSERT INTO bc_dm_removed VALUES($1,'linked')",[a]);
  assert.deepEqual(await page(),[]);
  await db.query("UPDATE accounts SET suspended_at=now() WHERE id=$1",[b]);
  assert.deepEqual(await page('different'),[]);
  await db.query('UPDATE accounts SET suspended_at=NULL');
  await db.query('CREATE OR REPLACE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$');
  assert.deepEqual(await page('different'),[]);
 }finally{
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await db.end();
 }
});

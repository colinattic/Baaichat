import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {initializeInbox,listInbox,changeInbox} from '../message-inbox.mjs';

test('inbox rejects stale sessions, invalid moves and malformed pages',async()=>{
 const good={from:'inbox',to:'pinned',accountId:'me'};
 for(const accountId of [null,undefined,'someoneElse'])
  await assert.rejects(changeInbox(null,'me','peer',{...good,accountId}),{status:409});
 await assert.rejects(listInbox(null,'me',{accountId:'someoneElse'}),{status:409});
 await assert.rejects(changeInbox(null,'me','me',good),{status:400});
 for(const body of [{from:'pinned'},{to:'deleted'},{from:'archived'},{to:true},{from:[]}]){
  await assert.rejects(changeInbox(null,'me','peer',{...good,...body}),{status:400});
 }
 for(const page of [-1,1.5,'1',[],null,Number.MAX_SAFE_INTEGER])
  await assert.rejects(listInbox(null,'me',{page}),{status:400});
 await assert.rejects(listInbox(null,'me',{archived:'false'}),{status:400});
});

const connectionString=process.env.DM_TEST_DATABASE_URL;
async function setup(fn){
 const schema='test_inbox_'+randomUUID().replaceAll('-','');
 const db=new pg.Pool({connectionString,options:'-c search_path='+schema});
 const [a,b,c,d]=Array.from({length:4},()=>randomUUID());
 try{
  await db.query(`CREATE SCHEMA ${schema};
   CREATE TABLE accounts(id uuid PRIMARY KEY,username text,red_verified boolean,suspended_at timestamptz);
   CREATE TABLE private_test_messages(id bigserial PRIMARY KEY,sender uuid,recipient uuid,
    created_at timestamptz DEFAULT now(),read_at timestamptz,hidden_by uuid,retained boolean DEFAULT true);
   CREATE TABLE blocks(x uuid,y uuid);
   CREATE FUNCTION bc_blocked(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$SELECT EXISTS(SELECT 1 FROM blocks WHERE x=$1 AND y=$2 OR x=$2 AND y=$1)$$;
   CREATE FUNCTION bc_dm_activity(uuid,uuid) RETURNS jsonb LANGUAGE sql AS $$SELECT null::jsonb$$;
   CREATE FUNCTION bc_badge(uuid) RETURNS text LANGUAGE sql AS $$SELECT null::text$$;`);
  await db.query("INSERT INTO accounts(id,username) VALUES ($1,'alice'),($2,'bob'),($3,'chris'),($4,'dana')",[a,b,c,d]);
  await initializeInbox(db);await initializeInbox(db);
  const move=(actor,peer,from,to)=>changeInbox(db,actor,peer,{from,to,accountId:actor});
  const list=(actor,archived=false,page=0)=>listInbox(db,actor,{archived,page});
  await fn({db,a,b,c,d,move,list});
 }finally{
  await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);await db.end();
 }
}

test('pins sort above recent chats, archives stay private and preserve unread messages', {skip:!connectionString},()=>setup(async({db,a,b,c,d,move,list})=>{
 assert.deepEqual((await list(a)).contacts,[]);
 await db.query(`INSERT INTO private_test_messages(sender,recipient,created_at)
  VALUES ($2,$1,now()-interval '2 days'),($1,$3,now()-interval '1 day'),($4,$1,now())`,[a,b,c,d]);
 const order=async()=> (await list(a)).contacts.map(row=>row.username);
 assert.deepEqual(await order(),['dana','chris','bob']);
 await move(a,b,'inbox','pinned');await move(a,c,'inbox','pinned');
 assert.deepEqual(await order(),['chris','bob','dana']);
 await move(a,c,'pinned','inbox');
 assert.deepEqual(await order(),['bob','dana','chris']);
 await move(a,b,'pinned','archived');
 await db.query('INSERT INTO private_test_messages(sender,recipient) VALUES($1,$2)',[b,a]);
 const inbox=await list(a),archive=await list(a,true);
 assert.equal(inbox.inboxCount,2);assert.equal(inbox.archiveCount,1);
 assert.equal(inbox.archiveUnread,2);assert.equal(archive.inboxUnread,1);
 assert.deepEqual(await order(),['dana','chris']);
 assert.equal(archive.contacts[0].username,'bob');assert.equal(archive.contacts[0].unread,2);
 assert.equal((await list(b)).contacts[0].state,'inbox');
 assert.equal((await list(b)).archiveCount,0);
 await move(b,a,'inbox','pinned');await move(a,b,'archived','inbox');
 assert.equal((await list(a)).contacts[0].state,'inbox');
 assert.equal((await list(b)).contacts[0].state,'pinned');
 assert.equal((await db.query('SELECT * FROM private_test_messages WHERE read_at IS NULL')).rowCount,4);
 const race=await Promise.allSettled([move(a,b,'inbox','pinned'),move(a,b,'inbox','archived')]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(race.find(r=>r.status==='rejected').reason.status,409);
 await db.query('DELETE FROM accounts WHERE id=$1',[b]);
 assert.equal((await db.query('SELECT 1 FROM bc_dm_inbox')).rowCount,0);
}));

test('hidden, expired, blocked and suspended conversations stay out of both folders and counts', {skip:!connectionString},()=>setup(async({db,a,b,c,d,move,list})=>{
 await db.query(`INSERT INTO private_test_messages(sender,recipient,created_at,retained,hidden_by)
  VALUES ($1,$2,now(),true,null),($3,$1,now(),true,$1),($4,$1,now()-interval '8 days',false,null)`,[a,b,c,d]);
 await move(a,b,'inbox','archived');
 await db.query('INSERT INTO blocks VALUES($1,$2)',[b,a]);
 for(const [owner,other,from,to] of [[a,c,'inbox','pinned'],[a,d,'inbox','archived'],[a,b,'archived','inbox'],[b,a,'inbox','archived'],[b,d,'inbox','pinned']])
  await assert.rejects(move(owner,other,from,to),{status:409});
 assert.equal((await list(a)).inboxCount,0);assert.equal((await list(a,true)).archiveCount,0);
 assert.equal((await list(a,true)).archiveUnread,0);
 await db.query('DELETE FROM blocks');
 await db.query('UPDATE accounts SET suspended_at=now() WHERE id=$1',[b]);
 assert.equal((await list(a,true)).contacts.length,0);
 await assert.rejects(move(a,b,'archived','inbox'),{status:409});
 await db.query('UPDATE accounts SET suspended_at=NULL');
 await db.query('DELETE FROM private_test_messages');
 assert.equal((await list(a,true)).archiveCount,0);
}));

test('older chats are reachable across pages and removing the final row clamps the page', {skip:!connectionString},()=>setup(async({db,a,move,list})=>{
 await db.query(`WITH people AS (
  INSERT INTO accounts(id,username) SELECT gen_random_uuid(),'user'||i FROM generate_series(1,51) i RETURNING id
 ) INSERT INTO private_test_messages(sender,recipient) SELECT id,$1 FROM people`,[a]);
 const front=await list(a),back=await list(a,false,1);
 assert.equal(front.contacts.length,50);assert.equal(back.contacts.length,1);
 assert.equal(new Set([...front.contacts,...back.contacts].map(x=>x.username)).size,51);
 const {rows:[peer]}=await db.query('SELECT id FROM accounts WHERE username=$1',[back.contacts[0].username]);
 await move(a,peer.id,'inbox','archived');
 assert.equal((await list(a,false,1)).page,0);
 assert.equal((await list(a,true)).contacts.length,1);
}));

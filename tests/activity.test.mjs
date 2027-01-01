import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { initializeActivity, saveActivity, touchActivity, pruneActivity } from '../activity.mjs';
import { initializePrivacy } from '../privacy.mjs';

// Run with ACTIVITY_TEST_DATABASE_URL pointing to a disposable PostgreSQL 16 database.
// Use an isolated schema, synthetic records and a single rolled-back transaction.
const url=process.env.ACTIVITY_TEST_DATABASE_URL;
test('DM activity requires consent and a current two-way conversation', {skip: !url}, async () => {
  const db=new pg.Client({connectionString:url});
  await db.connect();
  try {
    const schema='test_activity_'+randomUUID().replaceAll('-','');
    await db.query(`BEGIN; CREATE SCHEMA ${schema}; SET LOCAL search_path TO ${schema};
      CREATE TABLE accounts(id uuid PRIMARY KEY,suspended_at timestamptz);
      CREATE TABLE sessions(token_hash text PRIMARY KEY,account_id uuid,expires_at timestamptz);
      CREATE TABLE social_posts(id bigint PRIMARY KEY);
      CREATE TABLE social_follows(follower uuid,followed uuid);
      CREATE TABLE private_test_messages(sender uuid,recipient uuid,kind text,hidden_by uuid,created_at timestamptz DEFAULT now())`);
    await initializePrivacy(db);
    await initializeActivity(db);
    await initializeActivity(db);
    const a=randomUUID(), b=randomUUID();
    const view=async()=> (await db.query('SELECT bc_dm_activity($1,$2) AS result',[b,a])).rows[0].result;
    const send=(from,to,kind='text')=>db.query(
      'INSERT INTO private_test_messages(sender,recipient,kind) VALUES($1,$2,$3)',[from,to,kind]);
    await db.query('INSERT INTO accounts(id) VALUES ($1),($2)',[a,b]);
    await db.query(`INSERT INTO sessions(token_hash,account_id,expires_at) VALUES
      ('phone',$1,now()+interval '1 hour'),('web',$1,now()+interval '1 hour')`,[a]);
    assert.equal((await touchActivity(db,a,'phone')).enabled,false);
    await saveActivity(db,a,true,true);
    assert.equal((await touchActivity(db,a,'invalid')).enabled,false);
    assert.equal((await touchActivity(db,a,'phone')).enabled,true);
    assert.equal(await view(),null);
    await send(b,a);
    await send(a,b,'call');
    assert.equal(await view(),null);
    await send(a,b);
    assert.deepEqual(await view(),{active:true});
    await db.query('UPDATE private_test_messages SET hidden_by=$1 WHERE sender=$1',[a]);
    assert.equal(await view(),null);
    await db.query('UPDATE private_test_messages SET hidden_by=NULL');
    await touchActivity(db,a,'web');
    await db.query("DELETE FROM sessions WHERE token_hash='phone'");
    assert.deepEqual(await view(),{active:true});
    await db.query("UPDATE sessions SET active_until=now()-interval '1 second'");
    assert.deepEqual(await view(),{lastSeenMinutes:0});
    await db.query("UPDATE bc_activity SET seen_at=now()-interval '23 minutes'");
    assert.deepEqual(await view(),{lastSeenMinutes:20});
    await saveActivity(db,a,false,true);
    await touchActivity(db,a,'web');
    assert.deepEqual(await view(),{lastSeenMinutes:0});
    await saveActivity(db,a,true,false);
    assert.equal(await view(),null);
    await touchActivity(db,a,'web');
    assert.deepEqual(await view(),{active:true});
    for(const pair of [[a,b],[b,a]]){
      await db.query('INSERT INTO account_blocks(blocker,blocked) VALUES ($1,$2)',pair);
      assert.equal(await view(),null);
      await db.query('DELETE FROM account_blocks');
    }
    await db.query('UPDATE accounts SET suspended_at=now() WHERE id=$1',[a]);
    assert.equal(await view(),null);
    await db.query('UPDATE accounts SET suspended_at=NULL');
    await db.query("UPDATE private_test_messages SET created_at=now()-interval '8 days' WHERE sender=$1",[a]);
    assert.equal(await view(),null);
    await send(a,b);
    assert.deepEqual(await view(),{active:true});
    await saveActivity(db,a,false,false);
    assert.equal(await view(),null);
    assert.equal((await db.query('SELECT * FROM bc_activity')).rowCount,0);
    assert.equal((await db.query('SELECT * FROM sessions WHERE active_until IS NOT NULL')).rowCount,0);
    await saveActivity(db,a,false,true);
    await db.query("UPDATE bc_activity SET seen_at=now()-interval '8 days'");
    await pruneActivity(db);
    assert.equal((await db.query('SELECT seen_at FROM bc_activity')).rows[0].seen_at,null);
  } finally {
    try{await db.query('ROLLBACK');}finally{await db.end();}
  }
});

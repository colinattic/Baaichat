// Standalone PostgreSQL check, using the same in-memory setup as the other DB checks.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {social} from '../social.mjs';
import {initializePrivacy} from '../privacy.mjs';
const {PGlite}=await import(process.env.BAAICHAT_PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const pool={async query(sql,params=[]){
 const result=await db.query(sql,params);
 return {...result,rowCount:result.rows.length};
}};
try{
 await db.exec(`
  CREATE TABLE accounts(id uuid PRIMARY KEY, username varchar(32) UNIQUE NOT NULL,
    created_at timestamptz DEFAULT now(),suspended_at timestamptz,red_verified boolean DEFAULT false,red_verified_month date);
  CREATE TABLE verification_applications(account_id uuid, reviewed_at timestamptz, status text, kind text);
  CREATE TABLE social_profiles(account_id uuid PRIMARY KEY,display_name text,avatar_version uuid,bio text);
  CREATE TABLE social_follows(follower uuid,followed uuid,PRIMARY KEY(follower,followed));
  CREATE TABLE social_posts(author uuid,removed_at timestamptz);
  CREATE FUNCTION bc_badge(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
 `);
 await initializePrivacy(pool);
 const viewer=randomUUID(),owner=randomUUID(),follower=randomUUID();
 const list=(kind='following',after=null)=>social(pool,{id:viewer},{action:'connections',username:'owner',list:kind,after});
 await db.query("INSERT INTO accounts(id,username) VALUES ($1,'viewer'),($2,'owner'),($3,'reader')",[viewer,owner,follower]);
 assert.deepEqual(await list(),{people:[],more:false});
 await db.query('INSERT INTO social_follows VALUES ($1,$2)',[follower,owner]);
 await db.exec(`
  INSERT INTO accounts(id,username) SELECT gen_random_uuid(),'member'||lpad(i::text,2,'0') FROM generate_series(1,34) i;
  INSERT INTO social_follows SELECT o.id,a.id FROM accounts o,accounts a WHERE o.username='owner' AND a.username LIKE 'member%';
  UPDATE accounts SET suspended_at=now() WHERE username='member34';
  INSERT INTO account_blocks SELECT v.id,b.id FROM accounts v,accounts b WHERE v.username='viewer' AND b.username='member33';
  INSERT INTO account_blocks SELECT b.id,v.id FROM accounts v,accounts b WHERE v.username='viewer' AND b.username='member32';
 `);
 assert.deepEqual((await list('followers')).people.map(x=>x.username),['reader']);
 const {profile}=await social(pool,{id:viewer},{action:'profile',username:'owner'});
 assert.equal(profile.following,31);
 assert.equal(profile.followers,1);
 const first=await list();
 assert.equal(first.people.length,30);
 assert.ok(first.more);
 assert.deepEqual(Object.keys(first.people[0]).sort(),['avatar_version','display_name','red_verified','username','verification']);
 const after=first.people.at(-1).username;
 const next=await list('following',after);
 assert.equal(next.more,false);
 assert.deepEqual(next.people.map(x=>x.username),['member31']);
 await assert.rejects(list('unknown'),{status:400});
 await assert.rejects(list('following','bad cursor'),{status:400});
 await db.query('UPDATE accounts SET private_profile=true WHERE id=$1',[owner]);
 await db.query('INSERT INTO follow_requests(requester,target) VALUES($1,$2)',[viewer,owner]);
 await assert.rejects(list(),{status:404});
 await db.query('DELETE FROM follow_requests');
 await db.query('INSERT INTO social_follows VALUES ($1,$2)',[viewer,owner]);
 assert.equal((await list()).people.length,30);
 await db.query('DELETE FROM social_follows WHERE follower=$1 AND followed=$2',[viewer,owner]);
 await assert.rejects(list('following',after),{status:404});
 await db.query('UPDATE accounts SET private_profile=false WHERE id=$1',[owner]);
 await db.query('INSERT INTO account_blocks(blocker,blocked) VALUES ($1,$2)',[owner,viewer]);
 await assert.rejects(list('followers'),{status:404});
 console.log('Connection lists, counts, pagination, blocks and private access checks passed.');
}finally{await db.close();}

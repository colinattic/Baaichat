import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {initializeVerification,verificationAction} from '../verification.mjs';

const review={action:'admin_review',decision:'approved_without_payment',reason:'Reference reviewed',id:randomUUID(),revision:randomUUID()};
const admin={id:randomUUID(),red_verified:true,is_moderator:true};

test('both red verification and moderator access are required to waive payment',async()=>{
 for(const [red_verified,is_moderator] of [[false,false],[true,false],[false,true]]){
  const actor={id:randomUUID(),red_verified,is_moderator};
  await assert.rejects(verificationAction(null,actor,review),{status:403});
  await assert.rejects(verificationAction(null,actor,{action:'admin_list'}),{status:403});
 }
});
test('invalid decisions, missing revision and empty reasons never reach the database',async()=>{
 for(const patch of [{decision:'waive'},{revision:''},{reason:' '}])
  await assert.rejects(verificationAction(null,admin,{...review,...patch}),{status:400});
});
// Uses temporary schema objects only. Run against an isolated local Postgres test database.
test('Blue approval, billing, protected badges, revocation and audit are consistent',{skip:!process.env.BC_VERIFICATION_TEST_DB},async()=>{
 const {Client}=await import('pg');
 const db=new Client({connectionString:process.env.BC_VERIFICATION_TEST_DB});
 await db.connect();
 const schema='test_blue_'+randomUUID().replaceAll('-','');
 const pool={query:(...args)=>db.query(...args),connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
 try{
  await db.query('CREATE SCHEMA '+schema);
  await db.query('SET search_path TO '+schema);
  await db.query(`CREATE TABLE accounts(id uuid PRIMARY KEY,username text,red_verified boolean DEFAULT false,is_moderator boolean DEFAULT false,suspended_at timestamptz);
    CREATE TABLE realtime_alerts(recipient uuid,event text CHECK(event IN ('approved','declined','revoked')))`);
  await initializeVerification(pool);
  await db.query("INSERT INTO accounts(id,username,red_verified,is_moderator) VALUES($1,'reviewer',true,true)",[admin.id]);
  const apply=async(actor,kind='blue')=>verificationAction(pool,actor,{action:'apply',kind,label:'Member',reference:'https://example.org',payment_waived:true});
  const get=actor=>verificationAction(pool,actor,{action:'get'});
  const member=async kind=>{
   const actor={id:randomUUID()};
   await db.query("INSERT INTO accounts(id,username) VALUES($1,'member')",[actor.id]);
   await apply(actor,kind);
   return actor;
  };
  const decide=(a,decision)=>verificationAction(pool,admin,{...review,id:a.id,revision:a.revision,decision});
  const free=await member('blue');
  const a=(await get(free)).application;
  assert.equal(a.payment_waived,false);
  await decide(a,'approved_without_payment');
  await initializeVerification(pool);
  assert.equal((await get(free)).badge,'blue');
  assert.equal((await get(free)).application.billing_status,null);
  await assert.rejects(verificationAction(pool,free,{action:'checkout'}),{status:409});
  await assert.rejects(decide(a,'approved_with_payment'),{status:409});
  await decide(a,'revoked');
  assert.equal((await get(free)).badge,null);
  await apply(free);
  await assert.rejects(decide(a,'approved_without_payment'),{status:409});
  const next=(await get(free)).application;
  assert.equal(next.payment_waived,false);
  await decide(next,'approved_with_payment');
  assert.equal((await get(free)).badge,null);
  await db.query("UPDATE verification_applications SET billing_status='active',paid_until=now()+interval '1 month' WHERE account_id=$1",[free.id]);
  assert.equal((await get(free)).badge,'blue');
  await db.query("UPDATE verification_applications SET paid_until=now()-interval '1 minute' WHERE account_id=$1",[free.id]);
  assert.equal((await get(free)).badge,null);
  assert.deepEqual((await db.query('SELECT action FROM verification_audit ORDER BY id')).rows.map(r=>r.action),['approved_without_payment','revoked','approved_with_payment']);
  assert.equal((await db.query('SELECT * FROM realtime_alerts')).rowCount,3);
  for(const kind of ['gray','gold']){
   const actor=await member(kind);
   const app=(await get(actor)).application;
   await assert.rejects(decide(app,'approved_without_payment'),{status:409});
   await decide(app,'approved');
   assert.equal((await get(actor)).badge,kind==='gray'?'gray':null);
  }
  const linked=await member('blue');
  await db.query("UPDATE verification_applications SET stripe_session_id='cs_test_pending' WHERE account_id=$1",[linked.id]);
  await assert.rejects(decide((await get(linked)).application,'approved_without_payment'),{status:409});
  assert.equal((await get(admin)).badge,'red');
 }finally{
  try{await db.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE')}finally{await db.end()}
 }
});

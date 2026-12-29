// Optional integration check using a disposable, in-memory PostgreSQL engine.
// Example: npm install --no-save @electric-sql/pglite && node tests/security-db-check.mjs
// No external database or application secrets are used.
import assert from 'node:assert/strict';
import { scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { initializeSecurity, securityAction, issueSession, pruneSecurityEvents } from '../security.mjs';
const { PGlite } = await import(process.env.BAAICHAT_PGLITE_MODULE || '@electric-sql/pglite');
const db=new PGlite();
const query=async(sql,params=[])=>{
 const result=await db.query(sql,params);
 return {...result,rowCount:result.affectedRows??result.rows.length};
};
const pool={query,connect:async()=>({query,release(){}})};
const derive=promisify(scryptCallback);
const derivePassword=(password,salt)=>derive(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});
const a={id:'11111111-1111-4111-8111-111111111111'};
const b={id:'22222222-2222-4222-8222-222222222222'};
const oldToken='a'.repeat(64),otherToken='b'.repeat(64),foreignToken='c'.repeat(64),newToken='d'.repeat(64);
const currentPassword='Fixture original password',newPassword='Fixture replacement password';
const salt='fixture-salt';
const credential={salt,password_hash:(await derivePassword(currentPassword,salt)).toString('hex')};
try{
 await query('CREATE TABLE accounts(id UUID PRIMARY KEY,password_hash VARCHAR(128) NOT NULL,salt VARCHAR(64) NOT NULL,suspended_at TIMESTAMPTZ)');
 await query('CREATE TABLE sessions(token_hash VARCHAR(64) PRIMARY KEY,account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,expires_at TIMESTAMPTZ NOT NULL)');
 await query('CREATE TABLE call_push_devices(session_hash VARCHAR(64) PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE)');
 for(const actor of [a,b])await query('INSERT INTO accounts(id,password_hash,salt) VALUES($1,$2,$3)',[actor.id,credential.password_hash,salt]);
 await query("INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')",[oldToken,a.id]);
 await initializeSecurity(pool);await initializeSecurity(pool);
 const legacy=await securityAction(pool,a,oldToken,{action:'get'},derivePassword);
 assert.equal(legacy.sessions[0].signed_in_at,null);
 assert.equal(legacy.sessions[0].device_label,'Unknown device');
 assert.equal(legacy.sessions[0].current,true);
 await issueSession(pool,a.id,credential,otherToken,'Chrome on Mac');
 await issueSession(pool,b.id,credential,foreignToken,'Safari on iPhone');
 await query('INSERT INTO call_push_devices VALUES($1),($2)',[otherToken,foreignToken]);
 const data=await securityAction(pool,a,oldToken,{action:'get'},derivePassword);
 const foreign=await securityAction(pool,b,foreignToken,{action:'get'},derivePassword);
 assert.equal(data.sessions.length,2);assert.equal(data.events.length,1);
 assert.equal(data.events[0].event,'login');
 assert.equal(data.sessions[0].current,true);
 assert.equal(JSON.stringify(data).includes(oldToken),false);
 assert.equal(JSON.stringify(data).includes(otherToken),false);
 assert.equal(JSON.stringify(data).includes(credential.password_hash),false);
 const other=data.sessions.find(s=>!s.current);
 await assert.rejects(securityAction(pool,a,oldToken,{action:'revoke',id:foreign.sessions[0].id,currentPassword},derivePassword),{status:409});
 await assert.rejects(securityAction(pool,a,oldToken,{action:'revoke',id:other.id,currentPassword:'Incorrect fixture password'},derivePassword),{status:403});
 assert.equal((await securityAction(pool,a,oldToken,{action:'get'},derivePassword)).sessions.length,2);
 assert.deepEqual(await securityAction(pool,a,oldToken,{action:'revoke',id:other.id,currentPassword},derivePassword),{revoked:1});
 await assert.rejects(securityAction(pool,a,otherToken,{action:'get'},derivePassword),{status:401});
 assert.equal((await query('SELECT * FROM call_push_devices WHERE session_hash=$1',[otherToken])).rows.length,0);
 assert.equal((await securityAction(pool,b,foreignToken,{action:'get'},derivePassword)).sessions.length,1);
 await issueSession(pool,a.id,credential,otherToken,'Chrome on Mac');
 assert.deepEqual(await securityAction(pool,a,oldToken,{action:'revoke_others',currentPassword},derivePassword),{revoked:1});
 await issueSession(pool,a.id,credential,otherToken,'Chrome on Mac');
 assert.deepEqual(await securityAction(pool,a,oldToken,{action:'change_password',currentPassword,newPassword},derivePassword),{signInRequired:true});
 for(const t of [oldToken,otherToken])await assert.rejects(securityAction(pool,a,t,{action:'get'},derivePassword),{status:401});
 await assert.rejects(issueSession(pool,a.id,credential,newToken,'Chrome on Mac'),{status:409});
 const updated=(await query('SELECT password_hash,salt FROM accounts WHERE id=$1',[a.id])).rows[0];
 assert.notEqual(updated.salt,salt);assert.equal((await derivePassword(newPassword,updated.salt)).toString('hex'),updated.password_hash);
 await issueSession(pool,a.id,updated,newToken,'Chrome on Mac');
 assert.equal((await securityAction(pool,a,newToken,{action:'get'},derivePassword)).events.some(e=>e.event==='password_changed'),true);
 assert.equal((await securityAction(pool,b,foreignToken,{action:'get'},derivePassword)).sessions.length,1);
 await query("INSERT INTO bc_security_events(account_id,event,device_label,created_at) VALUES($1,'login','Unknown device',now()-interval '31 days')",[a.id]);
 await pruneSecurityEvents(pool);
 assert.equal((await query("SELECT id FROM bc_security_events WHERE created_at<now()-interval '30 days'")).rows.length,0);
 console.log('PostgreSQL integration checks passed: idempotent migration, legacy sessions, privacy, cross-account isolation, password reauthentication, per-session and bulk revocation, push cascade, password rotation, stale login rejection, event retention.');
}finally{await db.close();}

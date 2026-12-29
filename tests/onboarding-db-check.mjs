// Optional isolated PostgreSQL integration check. Install PGlite separately or
// set BAAICHAT_PGLITE_MODULE to its module path. Never uses a live database.
import assert from 'node:assert/strict';
import { initializeSecurity } from '../security.mjs';
import { createAccount, initializeOnboarding, validateRegistration, ONBOARDING_POLICY_VERSION } from '../onboarding.mjs';
const {PGlite}=await import(process.env.BAAICHAT_PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const query=async(sql,params=[])=>{const r=await db.query(sql,params);return {...r,rowCount:r.affectedRows??r.rows.length};};
const pool={query,connect:async()=>({query,release(){}})};
const credentials={password_hash:'a'.repeat(128),salt:'fixture-salt'};
try{
 await query("CREATE TABLE accounts(id UUID PRIMARY KEY,username VARCHAR(32) UNIQUE NOT NULL,password_hash VARCHAR(128) NOT NULL,salt VARCHAR(64) NOT NULL,suspended_at TIMESTAMPTZ,private_profile BOOLEAN NOT NULL DEFAULT false,dm_policy TEXT NOT NULL DEFAULT 'everyone',call_policy TEXT NOT NULL DEFAULT 'everyone')");
 await query('CREATE TABLE sessions(token_hash VARCHAR(64) PRIMARY KEY,account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,expires_at TIMESTAMPTZ NOT NULL)');
 await query('CREATE TABLE social_profiles(account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,display_name TEXT NOT NULL CHECK(char_length(display_name)<=60),bio TEXT NOT NULL CHECK(char_length(bio)<=180))');
 const legacy='11111111-1111-4111-8111-111111111111';
 await query('INSERT INTO accounts(id,username,password_hash,salt) VALUES($1,$2,$3,$4)',[legacy,'legacy',credentials.password_hash,credentials.salt]);
 await initializeSecurity(pool);await initializeOnboarding(pool);await initializeOnboarding(pool);
 const old=(await query('SELECT private_profile,onboarding_policy_version,onboarding_accepted_at FROM accounts WHERE id=$1',[legacy])).rows[0];
 assert.equal(old.private_profile,false);assert.equal(old.onboarding_policy_version,null);assert.equal(old.onboarding_accepted_at,null);
 const registration=validateRegistration({displayName:'Example',bio:'My bio',privateProfile:true,contactPolicy:'following',acceptedPolicies:true,policyVersion:ONBOARDING_POLICY_VERSION});
 const account=await createAccount(pool,'example',credentials,registration,'b'.repeat(64),'Chrome on Mac');
 const row=(await query('SELECT a.private_profile,a.dm_policy,a.call_policy,a.onboarding_policy_version,a.onboarding_accepted_at,p.display_name,p.bio FROM accounts a JOIN social_profiles p ON p.account_id=a.id WHERE a.id=$1',[account.id])).rows[0];
 assert.equal(row.private_profile,true);assert.equal(row.dm_policy,'following');assert.equal(row.call_policy,'following');
 assert.equal(row.onboarding_policy_version,ONBOARDING_POLICY_VERSION);assert.ok(row.onboarding_accepted_at);
 assert.equal(row.display_name,'Example');assert.equal(row.bio,'My bio');
 assert.equal((await query('SELECT token_hash FROM sessions WHERE account_id=$1',[account.id])).rows.length,1);
 assert.equal((await query("SELECT id FROM bc_security_events WHERE account_id=$1 AND event='login'",[account.id])).rows.length,1);
 await assert.rejects(createAccount(pool,'example',credentials,registration,'c'.repeat(64),'Unknown device'),{status:409});
 assert.equal((await query('SELECT id FROM accounts WHERE username=$1',['example'])).rows.length,1);
 const invalid={...registration,displayName:'x'.repeat(61)};
 await assert.rejects(createAccount(pool,'failed_profile',credentials,invalid,'d'.repeat(64),'Unknown device'));
 assert.equal((await query('SELECT id FROM accounts WHERE username=$1',['failed_profile'])).rows.length,0);
 console.log('Onboarding PostgreSQL checks passed: additive migration, unchanged existing users, persisted profile/visibility/contact consent, initial security session, duplicate rejection, transactional rollback.');
}finally{await db.close();}

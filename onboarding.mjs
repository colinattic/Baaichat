import { issueSessionInTransaction } from './security.mjs';
export const ONBOARDING_POLICY_VERSION='preview-2026-12-29';
const fail=(message,status=400)=>Object.assign(Error(message),{status});

export async function initializeOnboarding(pool){
 await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS onboarding_policy_version TEXT');
 await pool.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS onboarding_accepted_at TIMESTAMPTZ');
}
export function validateRegistration(b){
 const displayName=typeof b.displayName==='string'?b.displayName.trim():'';
 const bio=typeof b.bio==='string'?b.bio.trim():'';
 if(!displayName||displayName.length>60||/[\u0000-\u001f\u007f]/.test(displayName))throw fail('Enter a display name of 1–60 characters.');
 if((b.bio!==undefined&&typeof b.bio!=='string')||bio.length>180||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(bio))throw fail('Enter a bio of up to 180 characters.');
 if(typeof b.privateProfile!=='boolean'||!['following','everyone','nobody'].includes(b.contactPolicy))throw fail('Choose your visibility and contact preferences.');
 if(b.acceptedPolicies!==true||b.policyVersion!==ONBOARDING_POLICY_VERSION)throw fail('Review and accept the current terms and privacy notice to create an account.');
 return {displayName,bio,privateProfile:b.privateProfile,contactPolicy:b.contactPolicy};
}
// Account details, privacy settings, policy acknowledgement, and initial
// session are created together. A failed registration cannot leave a partial
// profile or an authenticated session behind.
export async function createAccount(pool,username,credentials,registration,tokenHash,label){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const r=await c.query(`INSERT INTO accounts(id,username,password_hash,salt,private_profile,dm_policy,call_policy,onboarding_policy_version,onboarding_accepted_at)
    VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,$6,now()) ON CONFLICT(username) DO NOTHING RETURNING id,username`,
    [username,credentials.password_hash,credentials.salt,registration.privateProfile,registration.contactPolicy,ONBOARDING_POLICY_VERSION]);
  if(!r.rowCount)throw fail('Username unavailable',409);
  const account=r.rows[0];
  await c.query('INSERT INTO social_profiles(account_id,display_name,bio) VALUES($1,$2,$3)',[account.id,registration.displayName,registration.bio]);
  await issueSessionInTransaction(c,account.id,credentials,tokenHash,label);
  await c.query('COMMIT');
  return account;
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
 finally{c.release();}
}

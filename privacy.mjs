import {saveActivity} from './activity.mjs';
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const policies=['everyone','following','nobody'];
function name(v){const n=typeof v==='string'?v.trim().toLowerCase():'';if(!/^[a-z0-9_]{3,32}$/.test(n))throw fail('Enter an exact username.');return n;}
// Clients from before the audience picker published to their profile's audience.
export function postAudience(value='public'){
 if(!['public','followers','only_me'].includes(value))throw fail('Choose who can see this post.');
 return value;
}
export async function initializePrivacy(pool){
 await pool.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS private_profile BOOLEAN NOT NULL DEFAULT false");
 await pool.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS dm_policy TEXT NOT NULL DEFAULT 'everyone' CHECK(dm_policy IN ('everyone','following','nobody'))");
 await pool.query("ALTER TABLE accounts ADD COLUMN IF NOT EXISTS call_policy TEXT NOT NULL DEFAULT 'everyone' CHECK(call_policy IN ('everyone','following','nobody'))");
 await pool.query('CREATE TABLE IF NOT EXISTS account_blocks(blocker UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,blocked UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(blocker,blocked),CHECK(blocker<>blocked))');
 await pool.query('CREATE INDEX IF NOT EXISTS account_blocks_reverse ON account_blocks(blocked,blocker)');
 await pool.query('CREATE TABLE IF NOT EXISTS follow_requests(requester UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,target UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(requester,target),CHECK(requester<>target))');
 await pool.query('CREATE INDEX IF NOT EXISTS follow_requests_target ON follow_requests(target,requester)');
 await pool.query(`CREATE OR REPLACE FUNCTION bc_blocked(x uuid,y uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM account_blocks b WHERE (b.blocker=x AND b.blocked=y) OR (b.blocker=y AND b.blocked=x)) $$`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_can_view(viewer uuid,owner uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM accounts a WHERE a.id=owner AND a.suspended_at IS NULL AND (viewer=owner OR (NOT bc_blocked(viewer,owner) AND (NOT a.private_profile OR EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=viewer AND f.followed=owner))))) $$`);
 // Existing rows retain the profile-based access rules. New private-account posts
 // keep a followers ceiling even if their author later makes the account public.
 await pool.query(`ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL
   DEFAULT 'public' CHECK (audience IN ('public','followers','only_me'))`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_post_audience(is_private boolean,choice text)
   RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT CASE WHEN is_private AND choice='public' THEN 'followers' ELSE choice END
   $$`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_can_view_post(viewer uuid,owner uuid,choice text)
   RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT bc_can_view(viewer,owner) AND (viewer=owner OR choice='public'
      OR (choice='followers' AND EXISTS(SELECT 1 FROM social_follows f
        WHERE f.follower=viewer AND f.followed=owner)))
   $$`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_can_contact(sender uuid,recipient uuid,channel text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT sender<>recipient AND NOT bc_blocked(sender,recipient) AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=sender AND a.suspended_at IS NULL) AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=recipient AND a.suspended_at IS NULL AND (CASE WHEN channel='call' THEN a.call_policy ELSE a.dm_policy END='everyone' OR (CASE WHEN channel='call' THEN a.call_policy ELSE a.dm_policy END='following' AND EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=recipient AND f.followed=sender)))) $$`);
}
async function transaction(pool,fn){const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(27483594)');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}}
export async function contactAllowed(pool,sender,recipient,channel){
 const r=await pool.query('SELECT bc_can_contact($1,$2,$3) AS allowed',[sender,recipient,channel]);return r.rows[0]?.allowed===true;
}
export async function followAction(pool,actor,b){
 if(typeof b.active!=='boolean'||name(b.username)===actor.username)throw fail('Invalid follow.');
 return transaction(pool,async c=>{
 const r=await c.query('SELECT id,private_profile FROM accounts WHERE username=$1 AND id<>$2 AND suspended_at IS NULL AND NOT bc_blocked($2,id)',[name(b.username),actor.id]);if(!r.rowCount)throw fail('Profile unavailable.',404);
 const t=r.rows[0],args=[actor.id,t.id];
 if(!b.active){await c.query('DELETE FROM follow_requests WHERE requester=$1 AND target=$2',args);await c.query('DELETE FROM social_follows WHERE follower=$1 AND followed=$2',args);return {followed:false,requested:false};}
 const f=await c.query('SELECT 1 FROM social_follows WHERE follower=$1 AND followed=$2',args);
 if(f.rowCount)return {followed:true,requested:false};
 if(t.private_profile){await c.query('INSERT INTO follow_requests(requester,target) VALUES($1,$2) ON CONFLICT DO NOTHING',args);return {followed:false,requested:true};}
 await c.query('DELETE FROM follow_requests WHERE requester=$1 AND target=$2',args);
 await c.query(`WITH inserted AS (INSERT INTO social_follows(follower,followed) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING follower,followed) INSERT INTO social_notifications(recipient,actor,kind,event_key) SELECT followed,follower,'follow','follow:'||follower::text FROM inserted ON CONFLICT DO NOTHING`,args);
 return {followed:true,requested:false};
 });
}
export async function privacyAction(pool,actor,b){
 const id=actor.id;
 if(b.action==='get'){
  const settings=await pool.query('SELECT private_profile,dm_policy,call_policy,COALESCE(show_active,false) AS show_active,COALESCE(show_last_seen,false) AS show_last_seen FROM accounts LEFT JOIN bc_activity ON account_id=id WHERE id=$1',[id]);
  const blocks=await pool.query('SELECT a.username,b.created_at FROM account_blocks b JOIN accounts a ON a.id=b.blocked WHERE b.blocker=$1 ORDER BY b.created_at DESC LIMIT 100',[id]);
  const requests=await pool.query('SELECT a.username,r.created_at FROM follow_requests r JOIN accounts a ON a.id=r.requester WHERE r.target=$1 AND a.suspended_at IS NULL AND NOT bc_blocked($1,a.id) ORDER BY r.created_at DESC LIMIT 100',[id]);
  const followers=await pool.query('SELECT a.username FROM social_follows f JOIN accounts a ON a.id=f.follower WHERE f.followed=$1 AND a.suspended_at IS NULL AND NOT bc_blocked($1,a.id) ORDER BY a.username LIMIT 100',[id]);
  return {settings:settings.rows[0],blocks:blocks.rows,requests:requests.rows,followers:followers.rows};
 }
 if(b.action==='save'){
  if(typeof b.privateProfile!=='boolean'||!policies.includes(b.dmPolicy)||!policies.includes(b.callPolicy))throw fail('Invalid privacy settings.');
  // Older clients omit both fields. Preserve their existing activity settings.
  const changeActivity=b.showActive!==undefined||b.showLastSeen!==undefined;
  if(changeActivity&&(typeof b.showActive!=='boolean'||typeof b.showLastSeen!=='boolean'))throw fail('Invalid activity settings.');
  return transaction(pool,async c=>{
   await c.query('UPDATE accounts SET private_profile=$2,dm_policy=$3,call_policy=$4 WHERE id=$1',[id,b.privateProfile,b.dmPolicy,b.callPolicy]);
   if(changeActivity)await saveActivity(c,id,b.showActive,b.showLastSeen);
   return {ok:true};
  });
 }
 if(!['block','unblock','approve','decline','remove_follower'].includes(b.action))throw fail('Invalid privacy action.');
 const user=name(b.username);if(user===actor.username)throw fail('Choose another account.');
 return transaction(pool,async c=>{
  const r=await c.query('SELECT id FROM accounts WHERE username=$1 AND id<>$2',[user,id]);if(!r.rowCount)throw fail('Account unavailable.',404);
  const target=r.rows[0].id,args=[id,target];
  if(b.action==='block'){
   const n=await c.query('SELECT count(*)::int AS count FROM account_blocks WHERE blocker=$1',[id]);if(n.rows[0].count>=100)throw fail('Block list is full.',429);
   await c.query('INSERT INTO account_blocks(blocker,blocked) VALUES($1,$2) ON CONFLICT DO NOTHING',args);
   await c.query('DELETE FROM social_follows WHERE (follower=$1 AND followed=$2) OR (follower=$2 AND followed=$1)',args);
   await c.query('DELETE FROM follow_requests WHERE (requester=$1 AND target=$2) OR (requester=$2 AND target=$1)',args);
  }else if(b.action==='unblock')await c.query('DELETE FROM account_blocks WHERE blocker=$1 AND blocked=$2',args);
  else if(b.action==='remove_follower')await c.query('DELETE FROM social_follows WHERE follower=$2 AND followed=$1',args);
  else if(b.action==='decline')await c.query('DELETE FROM follow_requests WHERE requester=$2 AND target=$1',args);
  else{
   const q=await c.query('DELETE FROM follow_requests WHERE requester=$2 AND target=$1 AND NOT bc_blocked($1,$2) AND EXISTS(SELECT 1 FROM accounts WHERE id=$2 AND suspended_at IS NULL) RETURNING requester,target',args);
   if(!q.rowCount)throw fail('Follow request unavailable.',404);
   await c.query('INSERT INTO social_follows(follower,followed) VALUES($2,$1) ON CONFLICT DO NOTHING',args);
  }return {ok:true};
 });
}

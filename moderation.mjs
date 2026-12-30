const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const reasons=['Spam','Harassment','Scam or fraud','Inappropriate content','Other'];
// Moderation may review reported follower posts, never an Only me post.
// Use the same policy for the queue and direct media requests (post alias p).
export const reviewablePost=`(p.audience='public' OR (p.audience='followers' AND
  EXISTS(SELECT 1 FROM social_reports report WHERE report.post_id=p.id)))`;
export async function initializeModeration(pool){
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_reports (id BIGSERIAL PRIMARY KEY,post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,reporter UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,reason TEXT NOT NULL CHECK(reason IN ('Spam','Harassment','Scam or fraud','Inappropriate content','Other')),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),resolved_at TIMESTAMPTZ,UNIQUE(post_id,reporter))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_reports_pending ON social_reports(post_id) WHERE resolved_at IS NULL');
 await pool.query(`CREATE TABLE IF NOT EXISTS moderation_audit (id BIGSERIAL PRIMARY KEY,moderator UUID NOT NULL REFERENCES accounts(id),action TEXT NOT NULL CHECK(action IN ('remove_post','restore_post','suspend_account','restore_account','dismiss_reports')),target_account UUID,target_post BIGINT,reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
}
export async function moderation(pool,caller,b){
 const id=caller.id;
 if(b.action==='report'){
  if(!validId(b.postId)||!reasons.includes(b.reason))throw fail('Choose a valid report reason.');
  const r=await pool.query(`INSERT INTO social_reports(post_id,reporter,reason) SELECT p.id,$2,$3 FROM social_posts p JOIN accounts a ON p.author=a.id
   WHERE p.id=$1 AND p.author<>$2 AND p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($2,p.author,p.audience) ON CONFLICT(post_id,reporter) DO NOTHING RETURNING id`,[b.postId,id,b.reason]);
  return {ok:true,submitted:r.rowCount>0};
 }
 // Never trust a client-supplied role or badge; caller was loaded from the authenticated session.
 if(caller.is_moderator!==true||caller.red_verified!==true)throw fail('Moderator access required.',403);
 if(b.action==='mod_list'){
  const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
  if(name&&!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Enter an exact username.');
  const result=await pool.query(`SELECT p.id,p.body,p.photo_jpeg IS NOT NULL AS has_photo,p.clip_mp4 IS NOT NULL AS has_clip,p.created_at,p.removed_at,a.username,a.red_verified,a.is_moderator,
   (SELECT count(*)::int FROM social_reports r WHERE r.post_id=p.id AND r.resolved_at IS NULL) AS reports,
   ARRAY(SELECT DISTINCT r.reason FROM social_reports r WHERE r.post_id=p.id AND r.resolved_at IS NULL ORDER BY r.reason) AS reasons
   FROM social_posts p JOIN accounts a ON a.id=p.author WHERE ${reviewablePost} AND ($1='' OR a.username=$1) AND ($2::boolean=false OR EXISTS(SELECT 1 FROM social_reports r WHERE r.post_id=p.id AND r.resolved_at IS NULL))
   ORDER BY reports DESC,p.id DESC LIMIT 50`,[name,b.reported===true]);
  const accounts=await pool.query(`SELECT username,red_verified,is_moderator,suspended_at FROM accounts WHERE ($1='' OR username=$1) ORDER BY created_at DESC LIMIT 50`,[name]);
  const audit=await pool.query(`SELECT m.action,m.target_post,m.reason,m.created_at,a.username AS target_username FROM moderation_audit m LEFT JOIN accounts a ON m.target_account=a.id ORDER BY m.id DESC LIMIT 30`);
  return {posts:result.rows,accounts:accounts.rows,audit:audit.rows};
 }
 const reason=typeof b.reason==='string'?b.reason.trim():'';
 if(reason.length<3||reason.length>200)throw fail('Enter a reason (3–200 characters).');
 if(['mod_remove','mod_restore','mod_dismiss'].includes(b.action)){
  if(!validId(b.postId))throw fail('Invalid post.');
  if(b.action==='mod_dismiss'){
   const r=await pool.query(`WITH changed AS (UPDATE social_reports SET resolved_at=now() WHERE post_id=$1 AND resolved_at IS NULL RETURNING post_id)
    INSERT INTO moderation_audit(moderator,action,target_post,reason) SELECT $2,'dismiss_reports',$1,$3 WHERE EXISTS(SELECT 1 FROM changed) RETURNING id`,[b.postId,id,reason]);
   return {ok:true,changed:r.rowCount>0};
  }
  const removing=b.action==='mod_remove';
  const r=await pool.query(`WITH changed AS (
   UPDATE social_posts p SET removed_at=CASE WHEN $3::boolean THEN now() ELSE NULL END FROM accounts a
   WHERE p.id=$1 AND a.id=p.author AND ${reviewablePost} AND NOT a.red_verified AND NOT a.is_moderator AND ((p.removed_at IS NULL AND $3) OR (p.removed_at IS NOT NULL AND NOT $3)) RETURNING p.id,p.author
   ), resolved AS (UPDATE social_reports r SET resolved_at=now() FROM changed c WHERE r.post_id=c.id AND r.resolved_at IS NULL AND $3 RETURNING r.id)
   INSERT INTO moderation_audit(moderator,action,target_account,target_post,reason) SELECT $2,CASE WHEN $3 THEN 'remove_post' ELSE 'restore_post' END,c.author,c.id,$4 FROM changed c RETURNING id`,[b.postId,id,removing,reason]);
  if(!r.rowCount)throw fail('Post unavailable, already in that state, or protected from moderation.',409);return {ok:true};
 }
 if(['mod_suspend','mod_unsuspend'].includes(b.action)){
  const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
  if(!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Invalid username.');
  const suspending=b.action==='mod_suspend';
  const r=await pool.query(`WITH changed AS (
   UPDATE accounts SET suspended_at=CASE WHEN $3::boolean THEN now() ELSE NULL END
    WHERE username=$1 AND id<>$2 AND NOT red_verified AND NOT is_moderator AND ((suspended_at IS NULL AND $3) OR (suspended_at IS NOT NULL AND NOT $3)) RETURNING id
   ), revoked AS (DELETE FROM sessions s USING changed c WHERE s.account_id=c.id AND $3 RETURNING s.account_id)
   INSERT INTO moderation_audit(moderator,action,target_account,reason) SELECT $2,CASE WHEN $3 THEN 'suspend_account' ELSE 'restore_account' END,id,$4 FROM changed RETURNING id`,[name,id,suspending,reason]);
  if(!r.rowCount)throw fail('Account unavailable, already in that state, or protected.',409);return {ok:true};
 }
 throw fail('Unknown moderation action.');
}

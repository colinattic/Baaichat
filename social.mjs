const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const username=v=>{const n=typeof v==='string'?v.trim().toLowerCase():'';if(!/^[a-z0-9_]{3,32}$/.test(n))throw fail('Enter an exact username.');return n;};
const optional=(v,max)=>{if(typeof v!=='string'||v.trim().length>max)throw fail('Maximum '+max+' characters.');return v.trim();};
const clean=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw fail('Enter 1–'+max+' characters.');return v.trim();};
export async function initializeSocial(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS social_posts (id BIGSERIAL PRIMARY KEY, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_likes (post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(post_id,account_id))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_comments (id BIGSERIAL PRIMARY KEY, post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_profiles (account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, display_name TEXT NOT NULL CHECK(char_length(display_name)<=60), bio TEXT NOT NULL CHECK(char_length(bio)<=180))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_follows (follower UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, followed UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(follower,followed), CHECK(follower<>followed))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_followed ON social_follows(followed)');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_saved (account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, PRIMARY KEY(account_id,post_id))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_saved_post ON social_saved(post_id)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_author ON social_posts(author,id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_comments_post ON social_comments(post_id,id DESC)');
}
export async function social(pool,caller,b){
 const id=caller.id;
 if(b.action==='feed'){
  const before=b.before??null;if(before!==null&&!validId(before))throw fail('Invalid page.');
  const mode=b.mode??'all';if(!['all','following','saved','profile'].includes(mode))throw fail('Invalid feed.');
  const name=mode==='profile'?username(b.username):null;
  const result=await pool.query(`SELECT p.id,p.body,p.created_at,a.username,p.author=$1 AS mine,COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name,
   EXISTS(SELECT 1 FROM social_saved sv WHERE sv.post_id=p.id AND sv.account_id=$1) AS saved,
   (SELECT count(*)::int FROM social_likes l WHERE l.post_id=p.id) AS likes,
   EXISTS(SELECT 1 FROM social_likes l WHERE l.post_id=p.id AND l.account_id=$1) AS liked,
   (SELECT count(*)::int FROM social_comments c WHERE c.post_id=p.id) AS comments
   FROM social_posts p JOIN accounts a ON p.author=a.id LEFT JOIN social_profiles pr ON pr.account_id=a.id
   WHERE ($2::bigint IS NULL OR p.id<$2)
   AND ($3::text='all' OR ($3='following' AND (p.author=$1 OR EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=p.author)))
    OR ($3='saved' AND EXISTS(SELECT 1 FROM social_saved sv WHERE sv.account_id=$1 AND sv.post_id=p.id))
    OR ($3='profile' AND a.username=$4::text))
   ORDER BY p.id DESC LIMIT 21`,[id,before,mode,name]);
  return {posts:result.rows.slice(0,20),more:result.rows.length>20};
 }
 if(b.action==='post'){
  const body=clean(b.body,1000);
  const r=await pool.query('INSERT INTO social_posts(author,body) VALUES($1,$2) RETURNING id',[id,body]);return {id:r.rows[0].id};
 }
 if(b.action==='profile'){
  const name=username(b.username);
  const r=await pool.query(`SELECT a.username,a.id=$1 AS mine,COALESCE(NULLIF(p.display_name,''),a.username) AS display_name,COALESCE(p.bio,'') AS bio,
    (SELECT count(*)::int FROM social_posts WHERE author=a.id) AS posts,
    (SELECT count(*)::int FROM social_follows WHERE followed=a.id) AS followers,
    (SELECT count(*)::int FROM social_follows WHERE follower=a.id) AS following,
    EXISTS(SELECT 1 FROM social_follows WHERE follower=$1 AND followed=a.id) AS followed
    FROM accounts a LEFT JOIN social_profiles p ON a.id=p.account_id WHERE a.username=$2`,[id,name]);
  if(!r.rowCount)throw fail('Profile not found.',404);return {profile:r.rows[0]};
 }
 if(b.action==='edit_profile'){
  const display=optional(b.displayName,60),bio=optional(b.bio,180);
  await pool.query(`INSERT INTO social_profiles(account_id,display_name,bio) VALUES($1,$2,$3)
   ON CONFLICT(account_id) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio`,[id,display,bio]);return {ok:true};
 }
 if(b.action==='follow'){
  const name=username(b.username);if(typeof b.active!=='boolean'||name===caller.username)throw fail('Invalid follow.');
  const target=await pool.query('SELECT id FROM accounts WHERE username=$1 AND id<>$2',[name,id]);
  if(!target.rowCount)throw fail('Profile not found.',404);
  const other=target.rows[0].id;
  if(b.active)await pool.query('INSERT INTO social_follows(follower,followed) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,other]);
  else await pool.query('DELETE FROM social_follows WHERE follower=$1 AND followed=$2',[id,other]);
  return {ok:true};
 }
 if(b.action==='people'){
  const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
  if(!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Enter an exact username.');
  const r=await pool.query('SELECT username,id=$2 AS mine FROM accounts WHERE username=$1',[name,id]);
  return {people:r.rows};
 }
 if(!validId(b.postId))throw fail('Invalid post.');
 if(b.action==='save'){
  if(typeof b.active!=='boolean')throw fail('Invalid saved state.');
  if(b.active){await pool.query('INSERT INTO social_saved(account_id,post_id) SELECT $1,id FROM social_posts WHERE id=$2 ON CONFLICT DO NOTHING',[id,b.postId]);}
  else await pool.query('DELETE FROM social_saved WHERE account_id=$1 AND post_id=$2',[id,b.postId]);
  const r=await pool.query('SELECT EXISTS(SELECT 1 FROM social_saved WHERE account_id=$1 AND post_id=$2) AS saved',[id,b.postId]);
  return {saved:r.rows[0].saved};
 }
 if(b.action==='delete'){
  const r=await pool.query('DELETE FROM social_posts WHERE id=$1 AND author=$2 RETURNING id',[b.postId,id]);
  if(!r.rowCount)throw fail('Post not found or not yours.',404);return {ok:true};
 }
 if(b.action==='like'){
  if(typeof b.active!=='boolean')throw fail('Invalid reaction.');
  if(b.active)await pool.query('INSERT INTO social_likes(post_id,account_id) SELECT id,$2 FROM social_posts WHERE id=$1 ON CONFLICT DO NOTHING',[b.postId,id]);
  else await pool.query('DELETE FROM social_likes WHERE post_id=$1 AND account_id=$2',[b.postId,id]);
  const r=await pool.query('SELECT count(*)::int AS likes, bool_or(account_id=$2) AS liked FROM social_likes WHERE post_id=$1',[b.postId,id]);
  return {likes:r.rows[0].likes,liked:!!r.rows[0].liked};
 }
 if(b.action==='comments'){
  const r=await pool.query('SELECT c.id,c.body,c.created_at,a.username,c.author=$2 AS mine FROM social_comments c JOIN accounts a ON a.id=c.author WHERE c.post_id=$1 ORDER BY c.id DESC LIMIT 50',[b.postId,id]);return {comments:r.rows.reverse()};
 }
 if(b.action==='comment'){
  const body=clean(b.body,500);
  const r=await pool.query('INSERT INTO social_comments(post_id,author,body) SELECT id,$2,$3 FROM social_posts WHERE id=$1 RETURNING id',[b.postId,id,body]);if(!r.rowCount)throw fail('Post not found.',404);return {ok:true};
 }
 if(b.action==='delete_comment'){
  if(!validId(b.commentId))throw fail('Invalid comment.');
  const r=await pool.query('DELETE FROM social_comments WHERE id=$1 AND post_id=$2 AND author=$3 RETURNING id',[b.commentId,b.postId,id]);if(!r.rowCount)throw fail('Comment not found or not yours.',404);return {ok:true};
 }
 throw fail('Unknown action.');
}


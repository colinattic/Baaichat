const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const clean=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw fail('Enter 1–'+max+' characters.');return v.trim();};
export async function initializeSocial(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS social_posts (id BIGSERIAL PRIMARY KEY, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_likes (post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(post_id,account_id))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_comments (id BIGSERIAL PRIMARY KEY, post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_author ON social_posts(author,id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_comments_post ON social_comments(post_id,id DESC)');
}
export async function social(pool,caller,b){
 const id=caller.id;
 if(b.action==='feed'){
  const before=b.before??null;if(before!==null&&!validId(before))throw fail('Invalid page.');
  const result=await pool.query(`SELECT p.id,p.body,p.created_at,a.username,p.author=$1 AS mine,
   (SELECT count(*)::int FROM social_likes l WHERE l.post_id=p.id) AS likes,
   EXISTS(SELECT 1 FROM social_likes l WHERE l.post_id=p.id AND l.account_id=$1) AS liked,
   (SELECT count(*)::int FROM social_comments c WHERE c.post_id=p.id) AS comments
   FROM social_posts p JOIN accounts a ON p.author=a.id
   WHERE ($2::bigint IS NULL OR p.id<$2) ORDER BY p.id DESC LIMIT 21`,[id,before]);
  return {posts:result.rows.slice(0,20),more:result.rows.length>20};
 }
 if(b.action==='post'){
  const body=clean(b.body,1000);
  const r=await pool.query('INSERT INTO social_posts(author,body) VALUES($1,$2) RETURNING id',[id,body]);return {id:r.rows[0].id};
 }
 if(b.action==='people'){
  const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
  if(!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Enter an exact username.');
  const r=await pool.query('SELECT username,id=$2 AS mine FROM accounts WHERE username=$1',[name,id]);
  return {people:r.rows};
 }
 if(!validId(b.postId))throw fail('Invalid post.');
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

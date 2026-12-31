// A bounded, rule-based recommendation engine. It uses existing follows, likes
// and saves only; never private messages, paid badges, location or tracking.
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const tagPattern='(^|[^a-z0-9_])#([a-z0-9_]{2,32})(?![a-z0-9_])';
function searchTerm(raw){
 if(raw==null)return '';
 if(typeof raw!=='string'||raw.length>80)throw fail('Search up to 80 characters.');
 const q=raw.trim().toLowerCase();
 if(q&&q.length<2)throw fail('Enter at least two characters.');
 if(q.startsWith('#')&&!/^#[a-z0-9_]{2,32}$/.test(q))throw fail('Enter a hashtag with 2–32 letters, numbers or underscores.');
 return q;
}
export async function initDiscovery(pool){
 await pool.query('CREATE INDEX IF NOT EXISTS social_likes_member ON social_likes(account_id,post_id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_recent ON social_posts(created_at DESC) WHERE removed_at IS NULL');
}
// Use the same visibility and block checks as the existing feed. Discovery
// never recommends private-account content to the public, even if the viewer
// has been granted access. For You may include the viewer's approved follows.
export async function discoveryFeed(pool,actor,b){
 const id=actor.id,kind=b.kind??'recommended';
 if(!['recommended','popular','latest','clips'].includes(kind))throw fail('Invalid discovery filter.');
 const exclude=b.exclude??[];
 if(!Array.isArray(exclude)||exclude.length>100||exclude.some(v=>!validId(v)))throw fail('Invalid feed page.');
 if(exclude.length===100)return {posts:[],more:false};
 const q=searchTerm(b.q);
 if(kind==='recommended'&&q)throw fail('Invalid recommendation request.');
 if(q.startsWith('@'))return {posts:[],more:false};
 const result=await pool.query(`
 WITH candidates AS MATERIALIZED (
   SELECT p.id,p.author,p.price_cents,p.sold,p.body,p.created_at,bc_post_audience(a.private_profile,p.audience) AS audience,p.photo_jpeg IS NOT NULL AS has_photo,
     p.photo_alt,p.clip_mp4 IS NOT NULL AS has_clip,p.clip_seconds
   FROM social_posts p JOIN accounts a ON a.id=p.author
   WHERE p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($1,p.author,p.audience)
     AND ($2='recommended' OR (NOT a.private_profile AND p.audience='public'))
     AND ($2<>'clips' OR p.clip_mp4 IS NOT NULL)
     AND ($2<>'popular' OR p.created_at>=now()-interval '7 days' OR $3<>'')
     AND ($3='' OR CASE WHEN left($3,1)='#' THEN EXISTS(
       SELECT 1 FROM regexp_matches(lower(p.body),$5,'g') AS m(parts) WHERE m.parts[2]=substr($3,2))
       ELSE strpos(lower(p.body),$3)>0 END)
   ORDER BY p.id DESC LIMIT 350
 ), actions AS (
   (SELECT post_id FROM social_likes WHERE account_id=$1 AND $2='recommended' ORDER BY post_id DESC LIMIT 120)
   UNION
   (SELECT post_id FROM social_saved WHERE account_id=$1 AND $2='recommended' ORDER BY post_id DESC LIMIT 120)
 ), affinity AS (
   SELECT p.author,count(*)::int AS n FROM actions x JOIN social_posts p ON p.id=x.post_id
   WHERE p.removed_at IS NULL AND bc_can_view_post($1,p.author,p.audience) GROUP BY p.author
 ), details AS (
   SELECT p.id,p.author,p.price_cents,p.sold,p.body,p.created_at,p.audience,p.has_photo,p.photo_alt,false AS removed,p.has_clip,p.clip_seconds,
     a.username,a.red_verified,bc_badge(a.id) AS verification,p.author=$1 AS mine,
     COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name,pr.avatar_version,
     EXISTS(SELECT 1 FROM social_saved sv WHERE sv.post_id=p.id AND sv.account_id=$1) AS saved,
     EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=p.author) AS followed,
     l.n AS likes,l.eligible AS rank_likes,l.mine AS liked,c.n AS comments,c.unique_authors,
     COALESCE(af.n,0) AS affinity
   FROM candidates p JOIN accounts a ON a.id=p.author
   LEFT JOIN social_profiles pr ON pr.account_id=a.id LEFT JOIN affinity af ON af.author=p.author
   CROSS JOIN LATERAL (
     SELECT count(*)::int AS n,count(*) FILTER (WHERE la.suspended_at IS NULL AND NOT bc_blocked($1,la.id))::int AS eligible,
       COALESCE(bool_or(l.account_id=$1),false) AS mine
     FROM social_likes l JOIN accounts la ON la.id=l.account_id WHERE l.post_id=p.id
   ) l
   CROSS JOIN LATERAL (
     SELECT count(*)::int AS n,count(DISTINCT c.author)::int AS unique_authors FROM social_comments c
     JOIN accounts ca ON ca.id=c.author WHERE c.post_id=p.id AND ca.suspended_at IS NULL AND NOT bc_blocked($1,ca.id)
   ) c
 ), scored AS (
   SELECT d.*,14.0/(1+GREATEST(0,EXTRACT(EPOCH FROM (now()-created_at))/86400.0))
      +LEAST(12.0,3*ln(1.0+rank_likes+2*unique_authors))
      +CASE WHEN $2='recommended' THEN (CASE WHEN followed THEN 7 ELSE 0 END)
        +(CASE WHEN mine THEN 5 ELSE 0 END)+LEAST(12,2.5*affinity) ELSE 0 END AS score
   FROM details d
 ), ranked AS (
   SELECT s.*,ROW_NUMBER() OVER(PARTITION BY author ORDER BY score DESC,id DESC) AS author_rank FROM scored s
 )
 SELECT id,price_cents,sold,CASE WHEN price_cents IS NOT NULL THEN bc_can_contact($1,author,'dm') END AS can_message,body,created_at,audience,has_photo,photo_alt,removed,has_clip,clip_seconds,username,red_verified,verification,mine,display_name,avatar_version,saved,followed,likes,liked,comments
 FROM ranked WHERE NOT id=ANY($4::bigint[])
 ORDER BY CASE WHEN $2='latest' THEN 0 ELSE score-LEAST(10,2*(author_rank-1)) END DESC,id DESC LIMIT 21
 `,[id,kind,q,exclude,tagPattern]);
 const n=Math.min(20,100-exclude.length);
 return {posts:result.rows.slice(0,n),more:exclude.length+n<100&&result.rows.length>n};
}
export async function discoverySummary(pool,actor,b){
 const id=actor.id,q=searchTerm(b.q);
 const people=await pool.query(`
 WITH recent AS MATERIALIZED (
   SELECT p.author FROM social_posts p JOIN accounts a ON a.id=p.author
   WHERE p.removed_at IS NULL AND p.created_at>=now()-interval '30 days' AND a.suspended_at IS NULL
     AND NOT a.private_profile AND p.audience='public' AND NOT bc_blocked($1,p.author)
   ORDER BY p.id DESC LIMIT 350
 ), active AS (SELECT author,count(*) AS n FROM recent GROUP BY author)
 SELECT a.username,a.red_verified,bc_badge(a.id) AS verification,a.id=$1 AS mine,a.private_profile,
   p.avatar_version,COALESCE(NULLIF(p.display_name,''),a.username) AS display_name,
   EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=a.id) AS followed,
   EXISTS(SELECT 1 FROM follow_requests f WHERE f.requester=$1 AND f.target=a.id) AS requested
 FROM accounts a LEFT JOIN social_profiles p ON p.account_id=a.id LEFT JOIN active ac ON ac.author=a.id
 WHERE a.suspended_at IS NULL AND NOT bc_blocked($1,a.id)
   AND CASE WHEN $2='' THEN a.id<>$1 AND NOT a.private_profile AND ac.n>0 AND NOT EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=a.id)
     WHEN left($2,1)='#' THEN false
     WHEN left($2,1)='@' THEN strpos(a.username,substr($2,2))=1
     ELSE strpos(a.username,$2)>0 OR (NOT a.private_profile AND strpos(lower(COALESCE(p.display_name,'')),$2)>0) END
 ORDER BY CASE WHEN a.username=ltrim($2,'@') THEN 0 ELSE 1 END,COALESCE(ac.n,0) DESC,a.username LIMIT 8
 `,[id,q]);
 let topics=[];
 if(!q){
  const r=await pool.query(`
  WITH recent AS MATERIALIZED (
    SELECT p.id,p.author,p.body FROM social_posts p JOIN accounts a ON a.id=p.author
    WHERE p.removed_at IS NULL AND a.suspended_at IS NULL AND NOT a.private_profile AND p.audience='public'
      AND NOT bc_blocked($1,p.author) AND p.created_at>=now()-interval '7 days'
    ORDER BY p.id DESC LIMIT 350
  ), tags AS (
    SELECT DISTINCT r.id,r.author,m.parts[2] AS tag FROM recent r
    CROSS JOIN LATERAL regexp_matches(lower(r.body),$2,'g') AS m(parts)
  )
  SELECT tag,count(DISTINCT id)::int AS posts,count(DISTINCT author)::int AS creators FROM tags
  GROUP BY tag ORDER BY creators DESC,posts DESC,tag LIMIT 9
  `,[id,tagPattern]);
  topics=r.rows;
 }
 return {topics,people:people.rows};
}

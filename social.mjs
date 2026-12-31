import {initDiscovery,discoveryFeed,discoverySummary} from './discovery.mjs';
import {followAction,postAudience} from './privacy.mjs';
import {initializeClips,clipStorage} from './clips.mjs';
import {initializeModeration,moderation,reviewablePost} from './moderation.mjs';
import {randomUUID} from 'node:crypto';
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const username=v=>{const n=typeof v==='string'?v.trim().toLowerCase():'';if(!/^[a-z0-9_]{3,32}$/.test(n))throw fail('Enter an exact username.');return n;};
const optional=(v,max)=>{if(typeof v!=='string'||v.trim().length>max)throw fail('Maximum '+max+' characters.');return v.trim();};
const clean=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw fail('Enter 1–'+max+' characters.');return v.trim();};
function validatedJpeg(data,cap,limit,square=false){
 if(typeof data!=='string'||data.length>Math.ceil(cap/3)*4||data.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(data))throw fail('Invalid image. Please choose another picture.');
 const bytes=Buffer.from(data,'base64');
 if(bytes.toString('base64')!==data||bytes.length<100||bytes.length>cap||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)throw fail('Invalid JPEG image.');
 // Inspect JPEG segment boundaries and enforce bounded dimensions.
 let pos=2,dimensions=false,scan=false;
 while(pos<bytes.length-2){
  if(bytes[pos++]!==255)throw fail('Invalid JPEG image.');
  while(bytes[pos]===255)pos++;
  const marker=bytes[pos++];
  if(marker===0xda){
   if(!dimensions||pos+2>bytes.length)throw fail('Invalid JPEG image.');
   const len=bytes.readUInt16BE(pos);
   if(len<6||pos+len>=bytes.length-2)throw fail('Invalid JPEG image.');
   scan=true;break;
  }
  if(pos+2>bytes.length)throw fail('Invalid JPEG image.');
  const len=bytes.readUInt16BE(pos);if(len<2||pos+len>bytes.length-2)throw fail('Invalid JPEG image.');
  if((marker>=0xc0&&marker<=0xcf)&&![0xc4,0xc8,0xcc].includes(marker)){
   if(![0xc0,0xc2].includes(marker)||len<8||dimensions||bytes[pos+2]!==8||![1,3].includes(bytes[pos+7]))throw fail('Unsupported JPEG image.');
   const h=bytes.readUInt16BE(pos+3),w=bytes.readUInt16BE(pos+5);
   if(!w||!h||w>limit||h>limit||(square&&(w!==limit||h!==limit)))throw fail('Invalid image dimensions.');
   dimensions=true;
  }
  pos+=len;
 }
 if(!scan||!dimensions)throw fail('Invalid JPEG image.');
 return bytes;
}
export const validatedAvatar=data=>validatedJpeg(data,120000,320,true);
export const validatedPostPhoto=data=>validatedJpeg(data,350000,1280);
// Limit both compressed bytes and the animation's decoded workload.
function commentMediaBytes(data,type){
 if(type==='image/jpeg')return validatedPostPhoto(data);
 if(type!=='image/gif'||typeof data!=='string'||data.length>1333336)throw fail('Choose a photo or a GIF up to 1 MB.');
 const buf=Buffer.from(data,'base64');
 const invalid=()=>{throw fail('Choose a valid GIF up to 1 MB and 1024 × 1024 pixels.');};
 if(buf.length<26||buf.length>1000000||buf.toString('base64')!==data||!['GIF87a','GIF89a'].includes(buf.toString('ascii',0,6)))invalid();
 const w=buf.readUInt16LE(6),h=buf.readUInt16LE(8);
 if(!w||!h||w>1024||h>1024)invalid();
 const palette=flags=>(flags&128)?3*(2<<(flags&7)):0;
 let i=13+palette(buf[10]),frames=0;
 function blocks(){
   while(i<buf.length){
     const n=buf[i++];
     if(!n)return;
     i+=n;
   }
   invalid();
 }
 while(i<buf.length){
   const code=buf[i++];
   if(code===0x3b&&i===buf.length&&frames)return buf;
   if(code===0x21){i++;blocks();continue;}
   if(code!==0x2c||i+9>buf.length)invalid();
   const fw=buf.readUInt16LE(i+4),fh=buf.readUInt16LE(i+6);
   if(!fw||!fh||fw+buf.readUInt16LE(i)>w||fh+buf.readUInt16LE(i+2)>h)invalid();
   if(++frames>240||w*h*frames>40000000)throw fail('Try a shorter or smaller GIF.');
   i+=9+palette(buf[i+8]);
   if(i+1>=buf.length||buf[i]<2||buf[i]>8||!buf[i+1])invalid();
   i++;blocks();
 }
 invalid();
}

export async function readCommentMedia(pool,id,actor){
 if(!validId(id))return null;
 const result=await pool.query(`
   SELECT c.media AS bytes,c.media_type AS type
   FROM social_comments c JOIN social_posts p ON p.id=c.post_id JOIN accounts a ON a.id=c.author
   WHERE c.id=$1 AND c.media IS NOT NULL AND p.removed_at IS NULL AND bc_can_view_post($2,p.author,p.audience)
     AND a.suspended_at IS NULL AND NOT bc_blocked($2,c.author)`,[id,actor.id]);
 return result.rows[0]||null;
}

async function insertComment(pool,bytes,author,sql,params){
 if(!bytes)return pool.query(sql,params);
 const client=await pool.connect();
 try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(27483608)');
   const q=await client.query(`SELECT COALESCE(sum(octet_length(media)),0) AS total,
     COALESCE(sum(octet_length(media)) FILTER(WHERE author=$1),0) AS personal
     FROM social_comments WHERE media IS NOT NULL`,[author]);
   if(Number(q.rows[0].personal)+bytes.length>10000000||Number(q.rows[0].total)+bytes.length>100000000)
     throw fail('Comment media storage is full. You can still send text.',429);
   const result=await client.query(sql,params);
   await client.query('COMMIT');
   return result;
 }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}finally{client.release();}
}

export async function readPostPhoto(pool,id,actor){
 if(!validId(id))throw fail('Invalid post.',404);
 const result=await pool.query(`SELECT p.photo_jpeg FROM social_posts p JOIN accounts a ON p.author=a.id WHERE p.id=$1 AND ((p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($3,p.author,p.audience)) OR ($2::boolean AND ${reviewablePost}))`,[id,actor?.is_moderator===true&&actor?.red_verified===true,actor.id]);
 return result.rows[0]?.photo_jpeg||null;
}
export async function readAvatar(pool,name,version,actor){
 if(typeof version!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(version))throw fail('Image not found.',404);
 const result=await pool.query('SELECT p.avatar_jpeg FROM social_profiles p JOIN accounts a ON a.id=p.account_id WHERE a.username=$1 AND p.avatar_version=$2 AND a.suspended_at IS NULL AND NOT bc_blocked($3,a.id)',[username(name),version,actor.id]);
 return result.rows[0]?.avatar_jpeg||null;
}
export async function initializeSocial(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS social_posts (id BIGSERIAL PRIMARY KEY, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 1000), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS photo_jpeg BYTEA CHECK(octet_length(photo_jpeg)<=350000)');
 await pool.query("ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS photo_alt TEXT NOT NULL DEFAULT '' CHECK(char_length(photo_alt)<=200)");
 // Keep text-only posts nonempty, while allowing photos without captions. The replacement check is installed before removing the old check.
 await pool.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='social_posts'::regclass AND conname IN ('social_posts_content_check','social_posts_content_v2')) THEN ALTER TABLE social_posts ADD CONSTRAINT social_posts_content_check CHECK(char_length(body)<=1000 AND (char_length(body)>0 OR photo_jpeg IS NOT NULL)); END IF; END; $$`);
 await pool.query('ALTER TABLE social_posts DROP CONSTRAINT IF EXISTS social_posts_body_check');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_likes (post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(post_id,account_id))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_comments (id BIGSERIAL PRIMARY KEY, post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, body TEXT NOT NULL CHECK(char_length(body) BETWEEN 1 AND 500), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query(`ALTER TABLE social_comments
    ADD COLUMN IF NOT EXISTS media BYTEA CHECK(octet_length(media)<=1000000),
    ADD COLUMN IF NOT EXISTS media_type TEXT CHECK(media_type IN ('image/jpeg','image/gif')),
    ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS reply_to BIGINT REFERENCES social_comments(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS creator_liked BOOLEAN NOT NULL DEFAULT false`);
 await pool.query(`DO $$ BEGIN
   IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='social_comments'::regclass AND conname='social_comments_content_check') THEN
     ALTER TABLE social_comments ADD CONSTRAINT social_comments_content_check
       CHECK (char_length(body)<=500 AND (body<>'' OR media IS NOT NULL) AND (media IS NULL)=(media_type IS NULL));
     ALTER TABLE social_comments DROP CONSTRAINT IF EXISTS social_comments_body_check;
   END IF;
 END $$`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_comments_reply ON social_comments(reply_to) WHERE reply_to IS NOT NULL');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_comment_pins (
    post_id BIGINT PRIMARY KEY REFERENCES social_posts(id) ON DELETE CASCADE,
    comment_id BIGINT UNIQUE NOT NULL REFERENCES social_comments(id) ON DELETE CASCADE)`);
 await pool.query(`CREATE TABLE IF NOT EXISTS social_profiles (account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, display_name TEXT NOT NULL CHECK(char_length(display_name)<=60), bio TEXT NOT NULL CHECK(char_length(bio)<=180))`);
 await pool.query('ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS avatar_jpeg BYTEA CHECK(octet_length(avatar_jpeg)<=120000)');
 await pool.query('ALTER TABLE social_profiles ADD COLUMN IF NOT EXISTS avatar_version UUID');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_follows (follower UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, followed UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, PRIMARY KEY(follower,followed), CHECK(follower<>followed))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_followed ON social_follows(followed)');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_saved (account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, post_id BIGINT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE, PRIMARY KEY(account_id,post_id))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_saved_post ON social_saved(post_id)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_author ON social_posts(author,id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_comments_post ON social_comments(post_id,id DESC)');
 await pool.query(`CREATE TABLE IF NOT EXISTS social_notifications (id BIGSERIAL PRIMARY KEY,recipient UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,actor UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('like','comment','follow')),event_key TEXT NOT NULL,post_id BIGINT REFERENCES social_posts(id) ON DELETE CASCADE,comment_id BIGINT REFERENCES social_comments(id) ON DELETE CASCADE,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),read_at TIMESTAMPTZ,CHECK(recipient<>actor),UNIQUE(recipient,event_key))`);
 await pool.query('CREATE INDEX IF NOT EXISTS social_notifications_recipient ON social_notifications(recipient,id DESC)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_notifications_unread ON social_notifications(recipient,id DESC) WHERE read_at IS NULL');
 await pool.query("DELETE FROM social_notifications WHERE created_at<now()-interval '30 days'");
 await pool.query(`CREATE TABLE IF NOT EXISTS realtime_alerts (
   id BIGSERIAL PRIMARY KEY,recipient UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
   caller UUID REFERENCES accounts(id) ON DELETE CASCADE,event TEXT NOT NULL CHECK(event IN ('approved','declined','revoked','missed')),
   created_at TIMESTAMPTZ NOT NULL DEFAULT now(),read_at TIMESTAMPTZ)`);
 await pool.query('ALTER TABLE realtime_alerts ADD COLUMN IF NOT EXISTS audio_only BOOLEAN NOT NULL DEFAULT false');
 await pool.query('CREATE INDEX IF NOT EXISTS realtime_inbox ON realtime_alerts(recipient,id DESC)');
 const expireAlerts=()=>pool.query("DELETE FROM realtime_alerts WHERE created_at<now()-interval '30 days'");
 await expireAlerts();setInterval(()=>expireAlerts().catch(()=>{}),3600000).unref();
 await initializeModeration(pool);
 // A physical item is a regular post with a USD price. Access and media rules stay shared.
 await pool.query(`ALTER TABLE social_posts
   ADD COLUMN IF NOT EXISTS price_cents INTEGER CHECK(price_cents BETWEEN 1 AND 99999999),
   ADD COLUMN IF NOT EXISTS featured_until TIMESTAMPTZ,
   ADD COLUMN IF NOT EXISTS sold BOOLEAN NOT NULL DEFAULT false`);
 await pool.query('CREATE INDEX IF NOT EXISTS shop_recent ON social_posts(id DESC) WHERE price_cents IS NOT NULL AND removed_at IS NULL');
 await initializeClips(pool);
 await initDiscovery(pool);
 setInterval(()=>pool.query("DELETE FROM social_notifications WHERE created_at<now()-interval '30 days'").catch(()=>{}),3600000).unref();

}
export async function social(pool,caller,b){
 const id=caller.id;
 if(b.action==='clip_storage')return clipStorage(pool,caller);
 if(b.action==='discover_feed')return discoveryFeed(pool,caller,b);
 if(b.action==='discover_summary')return discoverySummary(pool,caller,b);
 if(b.action==='report'||b.action.startsWith('mod_'))return moderation(pool,caller,b);
 if(b.action==='notifications'){
  // Keep the bell and the list in sync. A withdrawn or replaced reaction no longer
  // appears. Keep the event key for the normal retention window to avoid duplicate alerts.
  const visibleNotices=`
    FROM social_notifications n JOIN accounts a ON a.id=n.actor
    LEFT JOIN social_comments c ON c.id=n.comment_id AND c.post_id=n.post_id
    LEFT JOIN social_profiles pr ON pr.account_id=n.actor
    WHERE n.recipient=$1 AND n.created_at>=now()-interval '30 days'
      AND a.suspended_at IS NULL AND NOT bc_blocked($1,n.actor)
      AND (n.post_id IS NULL OR EXISTS(
        SELECT 1 FROM social_posts sp WHERE sp.id=n.post_id AND sp.removed_at IS NULL AND bc_can_view_post($1,sp.author,sp.audience)))
      AND (n.event_key NOT LIKE 'commentlike:%' OR c.creator_liked)
      AND (n.event_key NOT LIKE 'commentpin:%' OR EXISTS(
        SELECT 1 FROM social_comment_pins pin WHERE pin.post_id=n.post_id AND pin.comment_id=n.comment_id))`;
  const accountAlerts=`FROM realtime_alerts t LEFT JOIN accounts u ON u.id=t.caller
    WHERE t.recipient=$1 AND t.created_at>=now()-interval '30 days'
    AND (t.caller IS NULL OR (u.suspended_at IS NULL AND NOT bc_blocked($1,t.caller)))`;
  const counts=await pool.query(`SELECT
   (SELECT count(*)::int ${visibleNotices} AND n.read_at IS NULL)+(SELECT count(*)::int ${accountAlerts} AND t.read_at IS NULL) AS unread,
   (SELECT count(*)::int FROM private_test_messages WHERE recipient=$1 AND NOT bc_blocked(sender,recipient) AND read_at IS NULL AND created_at>=now()-interval '7 days') AS messages`,[id]);
  let items=[];
  if(b.list===true){
   const r=await pool.query(`SELECT n.id,n.kind,n.event_key LIKE 'reply:%' AS is_reply,
     split_part(n.event_key,':',1) AS event,n.post_id,n.comment_id,left(CASE WHEN c.body='' THEN CASE WHEN c.media_type='image/gif' THEN 'GIF' ELSE 'Photo' END ELSE c.body END,100) AS excerpt,
     n.created_at,n.read_at,a.username,a.red_verified,bc_badge(a.id) AS verification,
     pr.avatar_version,COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name
     ${visibleNotices} ORDER BY n.id DESC LIMIT 50`,[id]);
   const extra=await pool.query(`SELECT 'rt-'||t.id AS id,t.audio_only,t.event,t.created_at,t.read_at,
    CASE WHEN t.caller IS NULL THEN 'review' ELSE 'missed' END AS kind,
    COALESCE(u.username,'BaaiChat') AS username ${accountAlerts} ORDER BY t.id DESC LIMIT 50`,[id]);
   items=[...extra.rows,...r.rows].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,50);
  }
  return {...counts.rows[0],items};
 }
 if(b.action==='notification_read'){
  if(b.all===true){
   await pool.query("UPDATE realtime_alerts SET read_at=now() WHERE recipient=$1 AND read_at IS NULL",[id]);
   await pool.query("UPDATE social_notifications SET read_at=now() WHERE recipient=$1 AND read_at IS NULL AND created_at>=now()-interval '30 days'",[id]);
  }else{
   if(typeof b.id==='string'&&b.id.startsWith('rt-')&&validId(b.id.slice(3))){
    await pool.query('UPDATE realtime_alerts SET read_at=now() WHERE id=$1 AND recipient=$2 AND read_at IS NULL',[b.id.slice(3),id]);return {ok:true};
   }
   if(!validId(b.id))throw fail('Invalid notification.');
   await pool.query('UPDATE social_notifications SET read_at=now() WHERE id=$1 AND recipient=$2 AND read_at IS NULL',[b.id,id]);
  }
  return {ok:true};
 }
 // Trial placements are independent of payments and expire automatically.
 if(b.action==='featured_item'){
  const promo=await pool.query(`SELECT p.id,left(p.body,110) AS title,p.price_cents,a.username
    FROM social_posts p JOIN accounts a ON p.author=a.id
    WHERE p.featured_until>now() AND p.removed_at IS NULL AND NOT p.sold
    AND p.price_cents IS NOT NULL AND p.author<>$1 AND p.audience='public'
    AND NOT a.private_profile AND a.suspended_at IS NULL AND bc_can_view_post($1,p.author,p.audience)
    ORDER BY p.featured_until DESC LIMIT 1`,[id]);
  return {item:promo.rows[0]??null};
 }
 if(b.action==='feed'){
  const before=b.before??null;if(before!==null&&!validId(before))throw fail('Invalid page.');
  const mode=b.mode??'all';if(!['all','following','saved','profile','post','clips','shop'].includes(mode))throw fail('Invalid feed.');
  const query=mode==='shop'?optional(b.q??'',60):'';
  const name=mode==='profile'?username(b.username):null;const postId=mode==='post'?b.postId:null;if(mode==='post'&&!validId(postId))throw fail('Invalid post.');
  const result=await pool.query(`SELECT p.id,CASE WHEN p.removed_at IS NULL THEN p.price_cents END AS price_cents,p.sold,
   (p.featured_until>now() AND NOT a.private_profile AND p.audience='public' AND NOT p.sold) IS TRUE AS featured,
   CASE WHEN p.price_cents IS NOT NULL AND p.removed_at IS NULL THEN bc_can_contact($1,p.author,'dm') END AS can_message,
   bc_post_audience(a.private_profile,p.audience) AS audience,CASE WHEN p.removed_at IS NULL THEN p.body ELSE '' END AS body,p.created_at,(p.removed_at IS NULL AND p.photo_jpeg IS NOT NULL) AS has_photo,CASE WHEN p.removed_at IS NULL THEN p.photo_alt ELSE '' END AS photo_alt,p.removed_at IS NOT NULL AS removed,(p.removed_at IS NULL AND p.clip_mp4 IS NOT NULL) AS has_clip,p.clip_seconds,a.username,a.red_verified,bc_badge(a.id) AS verification,p.author=$1 AS mine,COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name,pr.avatar_version,
   EXISTS(SELECT 1 FROM social_saved sv WHERE sv.post_id=p.id AND sv.account_id=$1) AS saved,
   EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=p.author) AS followed,
   (SELECT count(*)::int FROM social_likes l WHERE l.post_id=p.id) AS likes,
   EXISTS(SELECT 1 FROM social_likes l WHERE l.post_id=p.id AND l.account_id=$1) AS liked,
   (SELECT count(*)::int FROM social_comments c JOIN accounts ca ON ca.id=c.author WHERE c.post_id=p.id AND ca.suspended_at IS NULL AND NOT bc_blocked($1,c.author)) AS comments
   FROM social_posts p JOIN accounts a ON p.author=a.id LEFT JOIN social_profiles pr ON pr.account_id=a.id
   WHERE ($2::bigint IS NULL OR p.id<$2) AND a.suspended_at IS NULL AND bc_can_view_post($1,p.author,p.audience) AND (p.removed_at IS NULL OR p.author=$1)
   AND (($3::text='shop' AND p.price_cents IS NOT NULL AND p.removed_at IS NULL
      AND (CASE WHEN $6::boolean THEN p.author=$1 ELSE NOT p.sold END)
      AND ($7::text='' OR strpos(lower(p.body),lower($7))>0))
    OR $3='all' OR ($3='clips' AND p.clip_mp4 IS NOT NULL AND p.removed_at IS NULL) OR ($3='following' AND (p.author=$1 OR EXISTS(SELECT 1 FROM social_follows f WHERE f.follower=$1 AND f.followed=p.author)))
    OR ($3='saved' AND EXISTS(SELECT 1 FROM social_saved sv WHERE sv.account_id=$1 AND sv.post_id=p.id))
    OR ($3='profile' AND a.username=$4::text) OR ($3='post' AND p.id=$5::bigint))
   ORDER BY p.id DESC LIMIT 21`,[id,before,mode,name,postId,b.mine===true,query]);
  return {posts:result.rows.slice(0,20),more:result.rows.length>20};
 }
 if(b.action==='post'){
  const audience=postAudience(b.audience);
  let price=null;
  if(Object.hasOwn(b,'priceCents')){
   if(!Number.isSafeInteger(b.priceCents)||b.priceCents<1||b.priceCents>99999999)throw fail('Enter a valid USD price.');
   clean(b.body,1000);
   price=b.priceCents;
  }
  if(!Object.hasOwn(b,'photo')){
   const body=clean(b.body,1000);
   const r=await pool.query(`INSERT INTO social_posts(author,body,audience,price_cents)
     SELECT id,$2,bc_post_audience(private_profile,$3),$4 FROM accounts
     WHERE id=$1 AND suspended_at IS NULL RETURNING id,audience`,[id,body,audience,price]);
   if(!r.rowCount)throw fail('Account unavailable.',403);
   return r.rows[0];
  }
  const body=optional(b.body??'',1000),alt=optional(b.alt??'',200),bytes=validatedPostPhoto(b.photo);
  // Serialize photo inserts so quotas cannot be bypassed by concurrent uploads.
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(27483591)');
   const q=await client.query('SELECT COALESCE(sum(octet_length(photo_jpeg)),0) AS total,COALESCE(sum(octet_length(photo_jpeg)) FILTER (WHERE author=$1),0) AS personal FROM social_posts WHERE photo_jpeg IS NOT NULL',[id]);
   if(Number(q.rows[0].personal)+bytes.length>8000000)throw fail('Your test photo storage limit is reached. Delete an old photo post to free space.',429);
   if(Number(q.rows[0].total)+bytes.length>100000000)throw fail('The test photo storage limit is reached.',429);
   const r=await client.query(`INSERT INTO social_posts(author,body,photo_jpeg,photo_alt,audience,price_cents)
     SELECT id,$2,$3,$4,bc_post_audience(private_profile,$5),$6 FROM accounts
     WHERE id=$1 AND suspended_at IS NULL RETURNING id,audience`,[id,body,bytes,alt,audience,price]);
   if(!r.rowCount)throw fail('Account unavailable.',403);
   await client.query('COMMIT');return r.rows[0];
  }catch(e){try{await client.query('ROLLBACK');}catch{}throw e;}finally{client.release();}
 }
 if(b.action==='connections'){
  const name=username(b.username),after=b.after==null?'':username(b.after);
  if(!['following','followers'].includes(b.list))throw fail('Invalid connection list.');
  // Only these fixed column names can enter the query. A page and its permission
  // check share a single snapshot, including when a follow is revoked mid-list.
  const [owner,member]=b.list==='following'?['follower','followed']:['followed','follower'];
  const result=await pool.query(`SELECT people.* FROM accounts owner
   LEFT JOIN LATERAL (
     SELECT a.username,COALESCE(NULLIF(p.display_name,''),a.username) AS display_name,
       p.avatar_version,a.red_verified,bc_badge(a.id) AS verification
     FROM social_follows f JOIN accounts a ON a.id=f.${member}
     LEFT JOIN social_profiles p ON p.account_id=a.id
     WHERE f.${owner}=owner.id AND a.username>$3 AND a.suspended_at IS NULL AND NOT bc_blocked($1,a.id)
     ORDER BY a.username LIMIT 31
   ) people ON true
   WHERE owner.username=$2 AND bc_can_view($1,owner.id)
   ORDER BY people.username`,[id,name,after]);
  if(!result.rowCount)throw fail('This list is private or unavailable.',404);
  const people=result.rows.filter(row=>row.username!==null);
  return {people:people.slice(0,30),more:people.length>30};
 }
 if(b.action==='profile'){
  const name=username(b.username);
  const r=await pool.query(`SELECT a.username,a.red_verified,bc_badge(a.id) AS verification,a.id=$1 AS mine,COALESCE(NULLIF(p.display_name,''),a.username) AS display_name,CASE WHEN bc_can_view($1,a.id) THEN COALESCE(p.bio,'') ELSE '' END AS bio,p.avatar_version,a.private_profile,bc_can_view($1,a.id) AS can_view,EXISTS(SELECT 1 FROM follow_requests f WHERE f.requester=$1 AND f.target=a.id) AS requested,
    to_char(a.created_at AT TIME ZONE 'UTC','FMMonth YYYY') AS joined_month,
    CASE WHEN a.red_verified THEN to_char(a.red_verified_month,'FMMonth YYYY')
      ELSE (SELECT to_char(v.reviewed_at AT TIME ZONE 'UTC','FMMonth YYYY')
            FROM verification_applications v WHERE v.account_id=a.id AND v.status='approved'
            AND v.kind=bc_badge(a.id)) END AS verified_month,
    CASE WHEN a.username='colinattic' THEN 'United Kingdom' END AS based_in,
    CASE WHEN bc_can_view($1,a.id) THEN (SELECT count(*)::int FROM social_posts WHERE author=a.id AND bc_can_view_post($1,author,audience) AND (removed_at IS NULL OR author=$1)) ELSE NULL END AS posts,
    (SELECT count(*)::int FROM social_follows f JOIN accounts m ON m.id=f.follower
      WHERE f.followed=a.id AND m.suspended_at IS NULL AND NOT bc_blocked($1,m.id)) AS followers,
    (SELECT count(*)::int FROM social_follows f JOIN accounts m ON m.id=f.followed
      WHERE f.follower=a.id AND m.suspended_at IS NULL AND NOT bc_blocked($1,m.id)) AS following,
    EXISTS(SELECT 1 FROM social_follows WHERE follower=$1 AND followed=a.id) AS followed
    FROM accounts a LEFT JOIN social_profiles p ON a.id=p.account_id WHERE a.username=$2 AND a.suspended_at IS NULL AND NOT bc_blocked($1,a.id)`,[id,name]);
  if(!r.rowCount)throw fail('Profile not found.',404);return {profile:r.rows[0]};
 }
 if(b.action==='edit_profile'){
  const display=optional(b.displayName,60),bio=optional(b.bio,180);
  if(Object.hasOwn(b,'avatar')){
   const bytes=b.avatar===null?null:validatedAvatar(b.avatar);
   const v=bytes?randomUUID():null;
   await pool.query(`INSERT INTO social_profiles(account_id,display_name,bio,avatar_jpeg,avatar_version) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(account_id) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio,avatar_jpeg=EXCLUDED.avatar_jpeg,avatar_version=EXCLUDED.avatar_version`,[id,display,bio,bytes,v]);
   return {ok:true,avatar_version:v};
  }
  await pool.query(`INSERT INTO social_profiles(account_id,display_name,bio) VALUES($1,$2,$3)
   ON CONFLICT(account_id) DO UPDATE SET display_name=EXCLUDED.display_name,bio=EXCLUDED.bio`,[id,display,bio]);return {ok:true};
 }
 if(b.action==='follow')return followAction(pool,caller,b);
 if(b.action==='people'){
  const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
  if(!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Enter an exact username.');
  const r=await pool.query('SELECT a.username,a.red_verified,bc_badge(a.id) AS verification,a.id=$2 AS mine,p.avatar_version FROM accounts a LEFT JOIN social_profiles p ON a.id=p.account_id WHERE a.username=$1 AND a.suspended_at IS NULL AND NOT bc_blocked($2,a.id)',[name,id]);
  return {people:r.rows};
 }
 if(!validId(b.postId))throw fail('Invalid post.');
 if(b.action!=='delete'&&b.action!=='delete_comment'){
  const visible=await pool.query('SELECT 1 FROM social_posts p JOIN accounts a ON p.author=a.id WHERE p.id=$1 AND p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($2,p.author,p.audience)',[b.postId,id]);
  if(!visible.rowCount)throw fail('This post is unavailable.',404);
 }
 if(b.action==='feature_listing'){
  if(!caller.is_moderator||!caller.red_verified)throw fail('Moderator access required.',403);
  if(typeof b.active!=='boolean')throw fail('Choose a listing.');
  const result=await pool.query(`UPDATE social_posts p SET featured_until=CASE WHEN $2 THEN now()+interval '7 days' ELSE NULL END
   FROM accounts a WHERE p.id=$1 AND p.author=a.id AND p.removed_at IS NULL AND p.price_cents IS NOT NULL
   AND NOT p.sold AND NOT a.private_profile AND p.audience='public' AND a.suspended_at IS NULL RETURNING p.id`,[b.postId,b.active]);
  if(!result.rowCount)throw fail('Only available public listings can be featured.',404);
  return {featured:b.active};
 }
 if(b.action==='listing_status'){
  if(typeof b.sold!=='boolean')throw fail('Select a listing status.');
  const changed=await pool.query(`UPDATE social_posts SET sold=$3,featured_until=CASE WHEN $3 THEN NULL ELSE featured_until END
   WHERE id=$1 AND author=$2 AND price_cents IS NOT NULL AND removed_at IS NULL RETURNING sold`,[b.postId,id,b.sold]);
  if(!changed.rowCount)throw fail('Listing unavailable.',404);
  return changed.rows[0];
 }
 if(b.action==='save'){
  if(typeof b.active!=='boolean')throw fail('Invalid saved state.');
  if(b.active){await pool.query('INSERT INTO social_saved(account_id,post_id) SELECT $1,id FROM social_posts WHERE id=$2 AND removed_at IS NULL AND bc_can_view_post($1,author,audience) ON CONFLICT DO NOTHING',[id,b.postId]);}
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
  if(b.active)await pool.query(`WITH inserted AS (INSERT INTO social_likes(post_id,account_id) SELECT p.id,$2 FROM social_posts p JOIN accounts a ON p.author=a.id WHERE p.id=$1 AND p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($2,p.author,p.audience) ON CONFLICT DO NOTHING RETURNING post_id,account_id)
  INSERT INTO social_notifications(recipient,actor,kind,event_key,post_id) SELECT p.author,i.account_id,'like','like:'||p.id::text||':'||i.account_id::text,p.id FROM inserted i JOIN social_posts p ON p.id=i.post_id WHERE p.author<>i.account_id ON CONFLICT DO NOTHING`,[b.postId,id]);
  else await pool.query('DELETE FROM social_likes WHERE post_id=$1 AND account_id=$2',[b.postId,id]);
  const r=await pool.query('SELECT count(*)::int AS likes, bool_or(account_id=$2) AS liked FROM social_likes WHERE post_id=$1',[b.postId,id]);
  return {likes:r.rows[0].likes,liked:!!r.rows[0].liked};
 }
 if(b.action==='comments'){
  const before=b.before??null;
  if(before!==null&&!validId(before))throw fail('Invalid comment page.');
  const focus=b.focusId??null;
  if(focus!==null&&!validId(focus))throw fail('Invalid comment.');
  // Bring a linked comment into the first page without bypassing visibility or
  // scanning page after page from the client. Keep it out of later pages.
  // Resolve reply context only for a visible parent on the same post.
  const r=await pool.query(`
    SELECT c.id,c.body,c.media_type,c.revision,c.created_at,c.creator_liked,a.username,a.red_verified,bc_badge(a.id) AS verification,
      c.author=$2 AS mine,p.avatar_version,(pin.comment_id IS NOT NULL) AS pinned,
      CASE WHEN target.id IS NOT NULL THEN parent.id END AS reply_to,
      target.username AS reply_username,
      CASE WHEN target.id IS NOT NULL THEN left(COALESCE(NULLIF(parent.body,''),CASE WHEN parent.media_type='image/gif' THEN 'GIF' ELSE 'Photo' END),90) END AS reply_excerpt
    FROM social_comments c
    JOIN accounts a ON a.id=c.author
    JOIN social_posts post ON post.id=c.post_id
    LEFT JOIN social_profiles p ON a.id=p.account_id
    LEFT JOIN social_comment_pins pin ON pin.post_id=c.post_id AND pin.comment_id=c.id
    LEFT JOIN social_comments parent ON parent.id=c.reply_to AND parent.post_id=c.post_id
    LEFT JOIN accounts target ON target.id=parent.author AND target.suspended_at IS NULL AND NOT bc_blocked($2,target.id)
    WHERE c.post_id=$1 AND a.suspended_at IS NULL AND NOT bc_blocked($2,c.author)
      AND post.removed_at IS NULL AND bc_can_view_post($2,post.author,post.audience)
      AND ($3::bigint IS NULL OR (c.id<$3 AND pin.comment_id IS NULL AND c.id IS DISTINCT FROM $4::bigint))
    ORDER BY pinned DESC,(c.id=$4::bigint) DESC,c.id DESC LIMIT 51`,[b.postId,id,before,focus]);
  const rows=r.rows.slice(0,50);
  return {comments:rows, nextBefore:r.rows.length>50?rows.at(-1).id:null};
 }
 if(b.action==='comment'){
  const bytes=b.media===undefined?null:commentMediaBytes(b.media,b.mediaType);
  const body=bytes?optional(b.body??'',500):clean(b.body,500),replyTo=b.replyTo??null;
  if(replyTo!==null&&!validId(replyTo))throw fail('Invalid reply.');
  const r=await insertComment(pool,bytes,id,`
    WITH inserted AS (
      INSERT INTO social_comments(post_id,author,body,reply_to,media,media_type)
      SELECT p.id,$2,$3,$4,$5,$6 FROM social_posts p
      WHERE p.id=$1 AND p.removed_at IS NULL AND bc_can_view_post($2,p.author,p.audience)
        AND ($4::bigint IS NULL OR EXISTS(
          SELECT 1 FROM social_comments parent JOIN accounts a ON a.id=parent.author
          WHERE parent.id=$4 AND parent.post_id=p.id AND a.suspended_at IS NULL AND NOT bc_blocked($2,a.id)))
      RETURNING id,post_id,author,reply_to
    ), notice AS (
      INSERT INTO social_notifications(recipient,actor,kind,event_key,post_id,comment_id)
      SELECT DISTINCT recipient,i.author,'comment',
        (CASE WHEN recipient=parent.author THEN 'reply:' ELSE 'comment:' END)||i.id::text,i.post_id,i.id
      FROM inserted i JOIN social_posts p ON p.id=i.post_id
      LEFT JOIN social_comments parent ON parent.id=i.reply_to
      CROSS JOIN LATERAL (VALUES(p.author),(parent.author)) AS recipients(recipient)
      WHERE recipient<>i.author AND bc_can_view_post(recipient,p.author,p.audience)
      ON CONFLICT DO NOTHING
    ) SELECT id FROM inserted`,[b.postId,id,body,replyTo,bytes,bytes?b.mediaType:null]);
  if(!r.rowCount)throw fail(replyTo?'That comment is unavailable.':'Post not found.',404);
  return {ok:true,id:r.rows[0].id};
 }
 if(b.action==='like_comment'||b.action==='pin_comment'){
  if(!validId(b.commentId)||typeof b.active!=='boolean')throw fail('Invalid comment action.');
  // Never rely on the client-supplied profile, author, badge, or a cached ownership flag.
  const target=`SELECT c.id,c.post_id,c.author,p.audience FROM social_comments c
    JOIN social_posts p ON p.id=c.post_id JOIN accounts a ON a.id=c.author
    WHERE p.id=$1 AND p.author=$2 AND p.removed_at IS NULL AND c.id=$3
      AND a.suspended_at IS NULL AND NOT bc_blocked($2,a.id)`;
  const like=b.action==='like_comment';
  let mutation;
  if(like){
    mutation=`UPDATE social_comments c SET creator_liked=$4 FROM target WHERE c.id=target.id RETURNING c.id`;
  }else if(b.active){
    mutation=`INSERT INTO social_comment_pins (post_id,comment_id) SELECT post_id,id FROM target
      ON CONFLICT (post_id) DO UPDATE SET comment_id=excluded.comment_id RETURNING comment_id AS id`;
  }else{
    mutation=`DELETE FROM social_comment_pins pin USING target WHERE pin.post_id=target.post_id
      AND pin.comment_id=target.id RETURNING pin.comment_id AS id`;
  }
  // The alert and the authorized action succeed together. Never alert the creator
  // for reacting to their own comment or send an alert when undoing an action.
  const result=await pool.query(`
    WITH target AS (${target}), changed AS (${mutation}), notice AS (
      INSERT INTO social_notifications(recipient,actor,kind,event_key,post_id,comment_id)
      SELECT t.author,$2,'comment',$5::text||t.id::text,t.post_id,t.id
      FROM target t JOIN changed ON changed.id=t.id
      WHERE $4::boolean AND t.author<>$2 AND bc_can_view_post(t.author,$2,t.audience)
      ON CONFLICT (recipient,event_key) DO NOTHING
    ) SELECT id FROM changed`,[b.postId,id,b.commentId,b.active,like?'commentlike:':'commentpin:']);
  if(!result.rowCount)throw fail('Only the post creator can manage a visible comment on this post.',403);
  return {ok:true,active:b.active};
 }
 if(b.action==='edit_comment'){
  if(!validId(b.commentId)||!Number.isSafeInteger(b.revision)||b.revision<0||b.revision>2147483646)
    throw fail('Invalid comment or revision.');
  const body=optional(b.body,500);
  if(!body){
    const attachment=await pool.query('SELECT 1 FROM social_comments WHERE id=$1 AND author=$2 AND post_id=$3 AND media IS NOT NULL',[b.commentId,id,b.postId]);
    if(!attachment.rowCount)throw fail('Write a comment first.');
  }
  // Match the revision the author opened so an older tab cannot overwrite a newer edit.
  const updated=await pool.query(`
    UPDATE social_comments c SET body=$4,revision=c.revision+1
    FROM social_posts p
    WHERE c.id=$1 AND c.author=$2 AND c.post_id=$3 AND c.revision=$5 AND c.body<>$4
      AND p.id=c.post_id AND p.removed_at IS NULL AND bc_can_view_post($2,p.author,p.audience)
    RETURNING c.body,c.revision`,[b.commentId,id,b.postId,body,b.revision]);
  if(!updated.rowCount)throw fail('This comment changed or is unavailable. Refresh before editing again.',409);
  return updated.rows[0];
 }
 if(b.action==='delete_comment'){
  if(!validId(b.commentId))throw fail('Invalid comment.');
  const r=await pool.query('DELETE FROM social_comments WHERE id=$1 AND post_id=$2 AND author=$3 RETURNING id',[b.commentId,b.postId,id]);if(!r.rowCount)throw fail('Comment not found or not yours.',404);return {ok:true};
 }
 throw fail('Unknown action.');
}







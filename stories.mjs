import {validatedPostPhoto} from './social.mjs';
import {inspectClip} from './clips.mjs';
export const MAX_STORY=3000000;
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
const reasons=['Spam','Harassment','Scam or fraud','Inappropriate content','Other'];
const moderator=actor=>actor.is_moderator===true&&actor.red_verified===true;
const visible='s.expires_at>now() AND s.removed_at IS NULL AND a.suspended_at IS NULL';
export async function initializeStories(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS stories(
 id BIGSERIAL PRIMARY KEY,author UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('image/jpeg','video/mp4')),media BYTEA NOT NULL CHECK(octet_length(media)<=3000000),
 caption TEXT NOT NULL DEFAULT '' CHECK(char_length(caption)<=200),seconds INTEGER NOT NULL CHECK(seconds BETWEEN 1 AND 30),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '24 hours',removed_at TIMESTAMPTZ)`);
 await pool.query('ALTER TABLE stories ADD COLUMN IF NOT EXISTS highlighted_at TIMESTAMPTZ');
 await pool.query('CREATE INDEX IF NOT EXISTS stories_expiry ON stories(expires_at)');
 await pool.query('CREATE INDEX IF NOT EXISTS stories_author ON stories(author,id DESC)');
 await pool.query(`CREATE TABLE IF NOT EXISTS story_views(story_id BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,viewer UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(story_id,viewer))`);
 await pool.query(`ALTER TABLE story_views ADD COLUMN IF NOT EXISTS reaction TEXT
   CHECK(reaction IN ('heart','laugh','wow','fire','clap'))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS story_reports(story_id BIGINT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,reporter UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),PRIMARY KEY(story_id,reporter))`);
 await pool.query(`CREATE TABLE IF NOT EXISTS story_audit(id BIGSERIAL PRIMARY KEY,story_id BIGINT NOT NULL,moderator UUID NOT NULL REFERENCES accounts(id),target_account UUID NOT NULL REFERENCES accounts(id),action TEXT NOT NULL CHECK(action IN ('remove','restore')),reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 const cleanup=async()=>{await pool.query('DELETE FROM stories WHERE expires_at<=now() AND highlighted_at IS NULL');await pool.query("DELETE FROM story_views v USING stories s WHERE v.story_id=s.id AND s.expires_at<=now()");await pool.query("DELETE FROM story_audit WHERE created_at<now()-interval '30 days'");};
 await cleanup();setInterval(()=>cleanup().catch(()=>{}),300000).unref();
}
export function inspectStory(kind,bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>MAX_STORY)throw fail('Story is too large.');
 if(kind==='image/jpeg'){validatedPostPhoto(bytes.toString('base64'));return 6;}
 if(kind==='video/mp4'){const seconds=inspectClip(bytes);if(seconds>30)throw fail('Story videos must be 30 seconds or shorter.');return seconds;}
 throw fail('Use a JPG photo or MP4 video.',415);
}
export async function uploadStory(pool,actor,kind,caption,bytes){
 const seconds=inspectStory(kind,bytes);
 if(typeof caption!=='string'||Array.from(caption.trim()).length>200)throw fail('Caption must be 200 characters or fewer.');
 const c=await pool.connect();try{
 await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(27483593)');
 await c.query('DELETE FROM stories WHERE expires_at<=now() AND highlighted_at IS NULL');
 const q=await c.query('SELECT COALESCE(sum(octet_length(media)),0) AS total,COALESCE(sum(octet_length(media)) FILTER(WHERE author=$1),0) AS personal,count(*) FILTER(WHERE author=$1) AS count FROM stories',[actor.id]);
 if(Number(q.rows[0].personal)+bytes.length>9000000||Number(q.rows[0].count)>=8)throw fail('Stories and Highlights share a limit of 8 items and 9 MB. Delete a Story or remove an expired Highlight to free space.',429);
 if(Number(q.rows[0].total)+bytes.length>40000000)throw fail('Test story storage is full.',429);
 const r=await c.query('INSERT INTO stories(author,kind,media,caption,seconds) SELECT id,$2,$3,$4,$5 FROM accounts WHERE id=$1 AND suspended_at IS NULL RETURNING id',[actor.id,kind,bytes,caption.trim(),seconds]);
 if(!r.rowCount)throw fail('Account unavailable.',403);await c.query('COMMIT');return {id:r.rows[0].id};
 }catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}
}
export async function storyAction(pool,actor,b){
 if(b.action==='list'){
 const r=await pool.query(`SELECT s.id,s.kind,s.highlighted_at IS NOT NULL AS highlighted,CASE WHEN s.removed_at IS NULL THEN s.caption ELSE '' END AS caption,s.seconds,s.created_at,s.expires_at,s.removed_at IS NOT NULL AS removed,a.username,a.red_verified,bc_badge(a.id) AS verification,pr.avatar_version,COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name,s.author=$1 AS mine,
 EXISTS(SELECT 1 FROM story_views v WHERE v.story_id=s.id AND v.viewer=$1) AS seen,
 (s.removed_at IS NULL AND bc_can_contact($1,s.author,'dm')) AS can_reply,
 (a.message_key IS NOT NULL AND bc_can_contact($1,s.author,'dm')) AS reply_ready,
 (SELECT v.reaction FROM story_views v WHERE v.story_id=s.id AND v.viewer=$1) AS my_reaction,
 CASE WHEN s.author=$1 THEN (SELECT count(*)::int FROM story_views v JOIN accounts viewer ON viewer.id=v.viewer
   WHERE v.story_id=s.id AND viewer.suspended_at IS NULL AND NOT bc_blocked($1,v.viewer)) ELSE NULL END AS views
 FROM stories s JOIN accounts a ON s.author=a.id LEFT JOIN social_profiles pr ON pr.account_id=a.id WHERE ((${visible} AND bc_can_view($1,s.author)) OR (s.author=$1 AND s.removed_at IS NOT NULL AND s.expires_at>now() AND a.suspended_at IS NULL))
 ORDER BY (s.author=$1) DESC,s.id DESC LIMIT 100`,[actor.id]);return {stories:r.rows};
 }
 if(b.action==='highlights'){
  if(typeof b.username!=='string'||!b.username||b.username.length>80)throw fail('Invalid profile.');
  const r=await pool.query(`SELECT s.id,s.kind,s.caption,s.seconds,s.created_at,s.expires_at,s.author=$1 AS mine,
   true AS highlighted,true AS is_highlight,a.username,a.red_verified,bc_badge(a.id) AS verification,
   pr.avatar_version,COALESCE(NULLIF(pr.display_name,''),a.username) AS display_name
   FROM stories s JOIN accounts a ON a.id=s.author LEFT JOIN social_profiles pr ON pr.account_id=a.id
   WHERE a.username=$2 AND s.highlighted_at IS NOT NULL AND s.removed_at IS NULL AND bc_can_view($1,s.author)
   ORDER BY s.highlighted_at DESC,s.id DESC LIMIT 8`,[actor.id,b.username]);
  return {stories:r.rows};
 }
 if(b.action==='mod_list'){
 if(!moderator(actor))throw fail('Moderator access required.',403);
 const name=typeof b.username==='string'?b.username.trim().toLowerCase():'';
 if(name&&!/^[a-z0-9_]{3,32}$/.test(name))throw fail('Enter an exact username.');
 const r=await pool.query(`SELECT s.id,s.kind,s.caption,s.created_at,s.expires_at,s.removed_at,a.username,a.red_verified,a.is_moderator,
 (SELECT count(*)::int FROM story_reports r WHERE r.story_id=s.id) AS reports,
 ARRAY(SELECT DISTINCT r.reason FROM story_reports r WHERE r.story_id=s.id ORDER BY r.reason) AS reasons
 FROM stories s JOIN accounts a ON s.author=a.id WHERE (s.expires_at>now() OR s.highlighted_at IS NOT NULL) AND ($1='' OR a.username=$1)
 AND ($2::boolean=false OR EXISTS(SELECT 1 FROM story_reports r WHERE r.story_id=s.id)) ORDER BY reports DESC,s.id DESC LIMIT 50`,[name,b.reported===true]);
 const audit=await pool.query('SELECT x.action,x.story_id,x.reason,x.created_at,a.username AS target_username FROM story_audit x JOIN accounts a ON a.id=x.target_account ORDER BY x.id DESC LIMIT 30');return {stories:r.rows,audit:audit.rows};
 }
 if(!validId(b.id))throw fail('Invalid story.');
 if(b.action==='highlight'){
  if(typeof b.active!=='boolean')throw fail('Choose whether to highlight this story.');
  const r=await pool.query(`UPDATE stories SET highlighted_at=CASE WHEN $3::boolean THEN COALESCE(highlighted_at,now()) ELSE NULL END
    WHERE id=$1 AND author=$2 AND removed_at IS NULL AND (($3 AND expires_at>now()) OR (NOT $3 AND highlighted_at IS NOT NULL))
    RETURNING highlighted_at IS NOT NULL AS highlighted`,[b.id,actor.id,b.active]);
  if(!r.rowCount)throw fail('Story unavailable.',404);
  return r.rows[0];
 }
 if(b.action==='seen'){
 await pool.query(`INSERT INTO story_views(story_id,viewer) SELECT s.id,$2 FROM stories s JOIN accounts a ON a.id=s.author WHERE s.id=$1 AND s.author<>$2 AND ${visible} AND bc_can_view($2,s.author) ON CONFLICT DO NOTHING`,[b.id,actor.id]);return {ok:true};
 }
 if(b.action==='react'){
   if(b.reaction!==null&&!['heart','laugh','wow','fire','clap'].includes(b.reaction))throw fail('Choose a story reaction.');
   const result=await pool.query(`
     INSERT INTO story_views(story_id,viewer,reaction)
     SELECT s.id,$2,$3 FROM stories s JOIN accounts a ON a.id=s.author
     WHERE s.id=$1 AND s.author<>$2 AND ${visible} AND bc_can_view($2,s.author)
     ON CONFLICT (story_id,viewer) DO UPDATE SET reaction=excluded.reaction
     RETURNING reaction`,[b.id,actor.id,b.reaction]);
   if(!result.rowCount)throw fail('Story unavailable.',404);
   return result.rows[0];
 }
 if(b.action==='viewers'){
 const r=await pool.query(`SELECT a.username,v.viewed_at,v.reaction,count(*) OVER() AS total FROM story_views v JOIN accounts a ON a.id=v.viewer JOIN stories s ON s.id=v.story_id WHERE s.id=$1 AND s.author=$2 AND s.expires_at>now() AND s.removed_at IS NULL AND a.suspended_at IS NULL AND NOT bc_blocked($2,v.viewer) ORDER BY v.viewed_at DESC,v.viewer LIMIT 100 OFFSET $3`,[b.id,actor.id,Number.isSafeInteger(b.offset)&&b.offset>0?b.offset:0]);
 return {viewers:r.rows,total:Number(r.rows[0]?.total||0)};
 }
 if(b.action==='delete'){
 const r=await pool.query('DELETE FROM stories WHERE id=$1 AND author=$2 RETURNING id',[b.id,actor.id]);if(!r.rowCount)throw fail('Story unavailable.',404);return {ok:true};
 }
 if(b.action==='report'){
 if(!reasons.includes(b.reason))throw fail('Choose a report reason.');
 const r=await pool.query(`INSERT INTO story_reports(story_id,reporter,reason) SELECT s.id,$2,$3 FROM stories s JOIN accounts a ON a.id=s.author WHERE s.id=$1 AND s.author<>$2 AND (s.expires_at>now() OR s.highlighted_at IS NOT NULL) AND s.removed_at IS NULL AND bc_can_view($2,s.author) ON CONFLICT DO NOTHING RETURNING story_id`,[b.id,actor.id,b.reason]);return {submitted:r.rowCount>0};
 }
 if(['mod_remove','mod_restore'].includes(b.action)){
 if(!moderator(actor))throw fail('Moderator access required.',403);
 const reason=typeof b.reason==='string'?b.reason.trim():'';if(reason.length<3||reason.length>200)throw fail('Enter a reason (3–200 characters).');
 const removing=b.action==='mod_remove';
 const r=await pool.query(`WITH changed AS (UPDATE stories s SET highlighted_at=CASE WHEN $3::boolean THEN NULL ELSE highlighted_at END,removed_at=CASE WHEN $3::boolean THEN now() ELSE NULL END FROM accounts a
 WHERE s.id=$1 AND s.author=a.id AND (s.expires_at>now() OR s.highlighted_at IS NOT NULL) AND NOT a.red_verified AND NOT a.is_moderator AND ((s.removed_at IS NULL AND $3) OR (s.removed_at IS NOT NULL AND NOT $3)) RETURNING s.id,s.author)
 INSERT INTO story_audit(story_id,moderator,target_account,action,reason) SELECT id,$2,author,CASE WHEN $3 THEN 'remove' ELSE 'restore' END,$4 FROM changed RETURNING id`,[b.id,actor.id,removing,reason]);if(!r.rowCount)throw fail('Story unavailable or protected.',409);return {ok:true};
 }
 throw fail('Invalid story action.');
}
export async function readStory(pool,id,actor,range){
 if(!validId(id))throw fail('Story not found.',404);
 const clause='s.id=$1 AND (s.expires_at>now() OR s.highlighted_at IS NOT NULL) AND ((s.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view($5,s.author)) OR $2::boolean)';
 const q=await pool.query('SELECT octet_length(s.media) AS length,s.kind FROM stories s JOIN accounts a ON a.id=s.author WHERE '+clause.replace('$5','$3'),[id,moderator(actor),actor.id]);if(!q.rowCount)throw fail('Story expired or unavailable.',404);
 const {length:total,kind}=q.rows[0];let start=0,end=total-1,partial=false;
 if(range!==undefined){
 const m=/^bytes=(\d{0,10})-(\d{0,10})$/.exec(range);if(!m||(!m[1]&&!m[2]))return {total,invalid:true};
 if(!m[1]){const n=Number(m[2]);if(!n)return {total,invalid:true};start=Math.max(0,total-n);}else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
 if(start>=total||start>end)return {total,invalid:true};partial=true;
 }
 const r=await pool.query('SELECT substring(s.media from $3::int for $4::int) AS bytes FROM stories s JOIN accounts a ON a.id=s.author WHERE '+clause,[id,moderator(actor),start+1,end-start+1,actor.id]);if(!r.rowCount)throw fail('Story expired or unavailable.',404);
 return {bytes:r.rows[0].bytes,start,end,total,partial,kind};
}

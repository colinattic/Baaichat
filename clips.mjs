import {postAudience} from './privacy.mjs';
import {reviewablePost} from './moderation.mjs';
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const MB=1_000_000;
// The database retains its original ceiling so existing clips remain playable.
export const MAX_CLIP=15*MB;
const ACCOUNT_CLIP_BYTES=150*MB, SHARED_CLIP_BYTES=300*MB;
const READ_CHUNK=2*MB;
export const CLIP_TYPES=new Set(['video/mp4','video/quicktime','video/webm']);
const validId=id=>typeof id==='string'&&/^[1-9]\d{0,18}$/.test(id)&&BigInt(id)<=9223372036854775807n;
// Bounded ISO BMFF metadata inspection; no decoding or transcoding.
function boxes(b,start,end){
 const result=[];for(let p=start;p<end;){
  if(end-p<8||result.length>=10000)throw fail('Invalid MP4 structure.');
  let size=b.readUInt32BE(p),head=8;const type=b.toString('ascii',p+4,p+8);
  if(size===1){if(end-p<16)throw fail('Invalid MP4 structure.');const n=b.readBigUInt64BE(p+8);if(n>BigInt(end-p))throw fail('Invalid MP4 size.');size=Number(n);head=16;}
  if(size===0)size=end-p;
  if(size<head||size>end-p)throw fail('Invalid MP4 size.');
  result.push({type,start:p+head,end:p+size});p+=size;
 }return result;
}
function child(bs,type){const found=bs.filter(x=>x.type===type);if(found.length!==1)throw fail('Unsupported MP4 structure.');return found[0];}
function duration(b,x){
 const p=x.start,v=b[p];let scale,ticks;
 if(v===0&&x.end-p>=20){scale=b.readUInt32BE(p+12);ticks=b.readUInt32BE(p+16);}
 else if(v===1&&x.end-p>=32){scale=b.readUInt32BE(p+20);ticks=Number(b.readBigUInt64BE(p+24));}
 else throw fail('Invalid video duration.');
 const seconds=ticks/scale;if(!Number.isFinite(seconds)||seconds<=0||seconds>60)throw fail('Clips must be between 0 and 60 seconds.');return seconds;
}
export function inspectClip(b){
 if(!Buffer.isBuffer(b)||b.length<128||b.length>MAX_CLIP)throw fail('Choose an MP4 or MOV video up to 15 MB.');
 const top=boxes(b,0,b.length);child(top,'ftyp');
 if(top.some(x=>x.type==='moof')||!top.some(x=>x.type==='mdat'&&x.end>x.start))throw fail('Export a regular, non-fragmented MP4 video.');
 const moov=child(top,'moov'),children=boxes(b,moov.start,moov.end);
 if(children.some(x=>x.type==='mvex'))throw fail('Export a regular, non-fragmented MP4 video.');
 let seconds=duration(b,child(children,'mvhd')),video=false;
 for(const track of children.filter(x=>x.type==='trak')){
  const mdia=child(boxes(b,track.start,track.end),'mdia'),sub=boxes(b,mdia.start,mdia.end);
  const handler=child(sub,'hdlr');if(handler.end-handler.start<12)throw fail('Invalid track.');
  seconds=Math.max(seconds,duration(b,child(sub,'mdhd')));
  if(b.toString('ascii',handler.start+8,handler.start+12)==='vide')video=true;
 }
 if(!video)throw fail('Choose an MP4 containing video.');
 return Math.ceil(seconds);
}
// Validate ordinary WebM files, including the video track and bounded metadata.
// Unfinalized recordings with no duration need to be exported as a regular video.
function webmElements(b,start,end){
 const result=[];
 function vint(p,size){
  const first=b[p];if(!first)throw fail('Invalid WebM metadata.');
  let mask=128,len=1;while(!(first&mask)){mask>>=1;len++;}
  if(len>(size?8:4)||p+len>end)throw fail('Invalid WebM metadata.');
  let value=BigInt(size?first&(mask-1):first);
  for(let j=1;j<len;j++)value=value*256n+BigInt(b[p+j]);
  const unknown=size&&value===(1n<<BigInt(7*len))-1n;
  if(!unknown&&value>BigInt(Number.MAX_SAFE_INTEGER))throw fail('Invalid WebM size.');
  return {value:Number(value),len,unknown};
 }
 for(let p=start;p<end;){
  if(result.length>20000)throw fail('WebM structure is too complex.');
  const i=vint(p,false);p+=i.len;const n=vint(p,true);p+=n.len;
  if(n.unknown&&![0x18538067,0x1f43b675].includes(i.value))throw fail('Invalid WebM size.');
  const stop=n.unknown?end:p+n.value;if(stop>end||stop<p)throw fail('Invalid WebM size.');
  result.push({id:i.value,start:p,end:stop});p=stop;
 }
 return result;
}
function webmNumber(b,el){
 if(!el||el.end-el.start<1||el.end-el.start>6)throw fail('Invalid WebM number.');
 return b.readUIntBE(el.start,el.end-el.start);
}
function inspectWebm(b){
 if(!Buffer.isBuffer(b)||b.length<128||b.length>MAX_CLIP)throw fail('Choose a WebM video up to 15 MB.');
 const top=webmElements(b,0,b.length),header=top.find(e=>e.id===0x1a45dfa3),segment=top.find(e=>e.id===0x18538067);
 if(!header||!segment)throw fail('Choose a valid WebM video.');
 const doc=webmElements(b,header.start,header.end).find(e=>e.id===0x4282);
 if(!doc||b.toString('ascii',doc.start,doc.end)!=='webm')throw fail('Choose a WebM video, not a different Matroska format.');
 const items=webmElements(b,segment.start,segment.end),info=items.find(e=>e.id===0x1549a966),tracks=items.find(e=>e.id===0x1654ae6b);
 if(!info||!tracks||!items.some(e=>e.id===0x1f43b675&&e.end>e.start))throw fail('Incomplete WebM video.');
 const fields=webmElements(b,info.start,info.end);
 const scaleEl=fields.find(e=>e.id===0x2ad7b1),scale=scaleEl?webmNumber(b,scaleEl):1000000;
 const d=fields.find(e=>e.id===0x4489);
 if(!d||![4,8].includes(d.end-d.start))throw fail('WebM duration is missing. Export a finalized WebM or MP4 video.');
 const seconds=(d.end-d.start===4?b.readFloatBE(d.start):b.readDoubleBE(d.start))*scale/1e9;
 if(!Number.isFinite(seconds)||seconds<=0||seconds>60)throw fail('Clips must be between 0 and 60 seconds.');
 const video=webmElements(b,tracks.start,tracks.end).filter(e=>e.id===0xae).some(track=>{
  const t=webmElements(b,track.start,track.end),type=t.find(e=>e.id===0x83),codec=t.find(e=>e.id===0x86),v=t.find(e=>e.id===0xe0);
  if(!type||webmNumber(b,type)!==1||!codec||!v||!['V_VP8','V_VP9','V_AV1'].includes(b.toString('ascii',codec.start,codec.end)))return false;
  const dims=webmElements(b,v.start,v.end),w=webmNumber(b,dims.find(e=>e.id===0xb0)),h=webmNumber(b,dims.find(e=>e.id===0xba));
  return w>0&&h>0&&w<=4096&&h<=4096;
 });
 if(!video)throw fail('WebM must contain a supported VP8, VP9 or AV1 video track.');
 return Math.ceil(seconds);
}
// Reserve the entire requested range before delivery. Interrupted downloads
// count in full. A shared database counter survives restarts and concurrent reads.
export async function reserveClipBytes(pool,size,setting=process.env.CLIP_MONTHLY_LIMIT_MB){
 if(setting===undefined||setting==='')return;
 if(!/^(0|[1-9][0-9]{0,8})$/.test(setting))throw fail('Invalid clip delivery limit.',503);
 const limit=Number(setting)*1000000;
 if(!Number.isSafeInteger(size)||size<=0||size>limit)throw fail('Monthly clip playback limit reached.',429);
 const q=await pool.query(`INSERT INTO clip_delivery_months(month_start,bytes_reserved)
   VALUES(date_trunc('month',now() AT TIME ZONE 'UTC')::date,$1)
   ON CONFLICT(month_start) DO UPDATE SET bytes_reserved=clip_delivery_months.bytes_reserved+excluded.bytes_reserved
   WHERE clip_delivery_months.bytes_reserved+excluded.bytes_reserved<=$2 RETURNING month_start`,[size,limit]);
 if(!q.rowCount)throw fail('Monthly clip playback limit reached.',429);
}
export async function initializeClips(pool){
 await pool.query('CREATE TABLE IF NOT EXISTS clip_delivery_months(month_start date PRIMARY KEY,bytes_reserved bigint NOT NULL CHECK(bytes_reserved>=0))');
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_mp4 BYTEA');
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_seconds INTEGER CHECK(clip_seconds BETWEEN 1 AND 180)');
 await pool.query("ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_type TEXT NOT NULL DEFAULT 'video/mp4' CHECK(clip_type IN ('video/mp4','video/quicktime','video/webm'))");
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_upload_id UUID');
 // Install replacements before dropping previous checks. Idempotent on existing data.
 await pool.query(`DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='social_posts'::regclass AND conname='social_posts_clip_size_v3') THEN
   ALTER TABLE social_posts ADD CONSTRAINT social_posts_clip_size_v3 CHECK(octet_length(clip_mp4)<=50000000);
  END IF;
  ALTER TABLE social_posts DROP CONSTRAINT IF EXISTS social_posts_clip_size_v2;
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='social_posts'::regclass AND conname='social_posts_content_v2') THEN
   ALTER TABLE social_posts ADD CONSTRAINT social_posts_content_v2 CHECK(char_length(body)<=1000 AND (body<>'' OR photo_jpeg IS NOT NULL OR clip_mp4 IS NOT NULL));
  END IF;
 END $$`);
 await pool.query('ALTER TABLE social_posts DROP CONSTRAINT IF EXISTS social_posts_clip_mp4_check, DROP CONSTRAINT IF EXISTS social_posts_content_check');
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_clips ON social_posts(id DESC) WHERE clip_mp4 IS NOT NULL');
 await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS social_posts_clip_retry ON social_posts(author,clip_upload_id) WHERE clip_upload_id IS NOT NULL');
}
// The upload dialog only needs the signed-in account's own usage.
export async function clipStorage(pool,actor){
 const {rows:[row]}=await pool.query('SELECT COALESCE(sum(octet_length(clip_mp4)),0) AS used FROM social_posts WHERE author=$1 AND clip_mp4 IS NOT NULL',[actor.id]);
 return {used:Number(row.used),limit:ACCOUNT_CLIP_BYTES};
}
export async function uploadClip(pool,actor,caption,bytes,kind='video/mp4',uploadId=null,requestedAudience){
 const audience=postAudience(requestedAudience);
 if(!CLIP_TYPES.has(kind))throw fail('Choose MP4, MOV or WebM.');
 if(uploadId!==null&&(typeof uploadId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uploadId)))throw fail('Invalid upload ID.');
 const seconds=kind==='video/webm'?inspectWebm(bytes):inspectClip(bytes);
 if(typeof caption!=='string'||Array.from(caption.trim()).length>300)throw fail('Caption exceeds 300 characters.');
 const c=await pool.connect();try{
 await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(27483592)');
 if(uploadId){
  const existing=await c.query(`SELECT p.id,p.audience,bc_post_audience(a.private_profile,$3) AS requested FROM social_posts p JOIN accounts a ON a.id=p.author
    WHERE p.author=$1 AND p.clip_upload_id=$2 AND p.removed_at IS NULL AND a.suspended_at IS NULL`,[actor.id,uploadId,audience]);
  if(existing.rowCount){
   const {id,audience:stored,requested}=existing.rows[0];
   if(stored!==requested)throw fail('This video was already posted with a different audience. Check your profile before trying again.',409);
   await c.query('COMMIT');return {id,audience:stored};
  }
 }
 const q=await c.query('SELECT COALESCE(sum(octet_length(clip_mp4)),0) AS total,COALESCE(sum(octet_length(clip_mp4)) FILTER (WHERE author=$1),0) AS personal FROM social_posts WHERE clip_mp4 IS NOT NULL',[actor.id]);
 if(Number(q.rows[0].personal)+bytes.length>ACCOUNT_CLIP_BYTES)
  throw fail('This video would exceed your '+ACCOUNT_CLIP_BYTES/MB+' MB storage limit. Choose a smaller video or delete an old B-Clip.',429);
 if(Number(q.rows[0].total)+bytes.length>SHARED_CLIP_BYTES)
  throw fail('BaaiChat has too little shared storage for this video. Try again later.',429);
 // Put the large binary parameter last to avoid an extra buffer expansion in pg.
 const r=await c.query(`INSERT INTO social_posts(author,body,clip_mp4,clip_seconds,clip_type,clip_upload_id,audience)
   SELECT id,$2,$7,$3,$4,$5,bc_post_audience(private_profile,$6) FROM accounts
   WHERE id=$1 AND suspended_at IS NULL RETURNING id,audience`,[actor.id,caption.trim(),seconds,kind,uploadId,audience,bytes]);
 if(!r.rowCount)throw fail('Account unavailable.',403);await c.query('COMMIT');return r.rows[0];
 }catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}
}
export async function readClip(pool,id,actor,range){
 if(!validId(id))throw fail('Clip not found.',404);
 const moderator=actor.is_moderator===true&&actor.red_verified===true;
 const visible=`p.id=$1 AND p.clip_mp4 IS NOT NULL AND
  ((p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view_post($5,p.author,p.audience))
    OR ($2::boolean AND ${reviewablePost}))`;
 const q=await pool.query('SELECT octet_length(p.clip_mp4) AS length,p.clip_type AS kind FROM social_posts p JOIN accounts a ON p.author=a.id WHERE '+visible.replace('$5','$3'),[id,moderator,actor.id]);
 if(!q.rowCount)throw fail('Clip not found.',404);
 const total=q.rows[0].length;let start=0,end=total-1,partial=false;
 if(range!==undefined){
  const m=/^bytes=(\d{0,10})-(\d{0,10})$/.exec(range);if(!m||(!m[1]&&!m[2]))return {total,invalid:true};
  if(!m[1]){const n=Number(m[2]);if(!n)return {total,invalid:true};start=Math.max(0,total-n);}
  else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
  if(start>=total||start>end)return {total,invalid:true};partial=true;
 }
 // Stream bounded slices so concurrent viewers never load whole clips into memory.
 // Recheck visibility before each slice in case the clip is removed or access changes.
 async function* stream(){
  for(let offset=start;offset<=end;offset+=READ_CHUNK){
   const size=Math.min(READ_CHUNK,end-offset+1);
   const r=await pool.query('SELECT substring(p.clip_mp4 from $3::int for $4::int) AS bytes FROM social_posts p JOIN accounts a ON p.author=a.id WHERE '+visible,[id,moderator,offset+1,size,actor.id]);
   if(!r.rowCount||r.rows[0].bytes.length!==size)throw fail('Clip not found.',404);
   yield r.rows[0].bytes;
  }
 }
 return {stream,start,end,total,partial,kind:q.rows[0].kind};
}

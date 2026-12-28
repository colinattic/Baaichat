const fail=(message,status=400)=>Object.assign(Error(message),{status});
export const MAX_CLIP=6000000;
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
 const seconds=ticks/scale;if(!Number.isFinite(seconds)||seconds<=0||seconds>180)throw fail('Clips must be between 0 and 180 seconds.');return seconds;
}
export function inspectClip(b){
 if(!Buffer.isBuffer(b)||b.length<128||b.length>MAX_CLIP)throw fail('Choose an MP4 video up to 6 MB.');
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
export async function initializeClips(pool){
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_mp4 BYTEA CHECK(octet_length(clip_mp4)<=6000000)');
 await pool.query('ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS clip_seconds INTEGER CHECK(clip_seconds BETWEEN 1 AND 180)');
 await pool.query('CREATE INDEX IF NOT EXISTS social_posts_clips ON social_posts(id DESC) WHERE clip_mp4 IS NOT NULL');
}
export async function uploadClip(pool,actor,caption,bytes){
 const seconds=inspectClip(bytes);
 if(typeof caption!=='string'||Array.from(caption.trim()).length<1||Array.from(caption.trim()).length>300)throw fail('Enter a caption (1–300 characters).');
 const c=await pool.connect();try{
 await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(27483592)');
 const q=await c.query('SELECT COALESCE(sum(octet_length(clip_mp4)),0) AS total,COALESCE(sum(octet_length(clip_mp4)) FILTER (WHERE author=$1),0) AS personal FROM social_posts WHERE clip_mp4 IS NOT NULL',[actor.id]);
 if(Number(q.rows[0].personal)+bytes.length>18000000)throw fail('Your test clip storage is full. Delete an old clip to free space.',429);
 if(Number(q.rows[0].total)+bytes.length>80000000)throw fail('Test clip storage is full.',429);
 const r=await c.query('INSERT INTO social_posts(author,body,clip_mp4,clip_seconds) SELECT id,$2,$3,$4 FROM accounts WHERE id=$1 AND suspended_at IS NULL RETURNING id',[actor.id,caption.trim(),bytes,seconds]);
 if(!r.rowCount)throw fail('Account unavailable.',403);await c.query('COMMIT');return {id:r.rows[0].id};
 }catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}
}
export async function readClip(pool,id,actor,range){
 if(!validId(id))throw fail('Clip not found.',404);
 const moderator=actor.is_moderator===true&&actor.red_verified===true;
 const visible='p.id=$1 AND p.clip_mp4 IS NOT NULL AND ((p.removed_at IS NULL AND a.suspended_at IS NULL AND bc_can_view($5,p.author)) OR $2::boolean)';
 const q=await pool.query('SELECT octet_length(p.clip_mp4) AS length FROM social_posts p JOIN accounts a ON p.author=a.id WHERE '+visible.replace('$5','$3'),[id,moderator,actor.id]);
 if(!q.rowCount)throw fail('Clip not found.',404);
 const total=q.rows[0].length;let start=0,end=total-1,partial=false;
 if(range!==undefined){
  const m=/^bytes=(\d{0,10})-(\d{0,10})$/.exec(range);if(!m||(!m[1]&&!m[2]))return {total,invalid:true};
  if(!m[1]){const n=Number(m[2]);if(!n)return {total,invalid:true};start=Math.max(0,total-n);}
  else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
  if(start>=total||start>end)return {total,invalid:true};partial=true;
 }
 const r=await pool.query('SELECT substring(p.clip_mp4 from $3::int for $4::int) AS bytes FROM social_posts p JOIN accounts a ON p.author=a.id WHERE '+visible,[id,moderator,start+1,end-start+1,actor.id]);
 if(!r.rowCount)throw fail('Clip not found.',404);
 return {bytes:r.rows[0].bytes,start,end,total,partial};
}

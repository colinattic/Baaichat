import {validDelivery} from './message-devices.mjs';
import {withMediaQuota} from './media-quota.mjs';
import {randomUUID} from 'node:crypto';
const calls=new Map();
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const validId=x=>typeof x==='string'&&/^[1-9][0-9]{0,18}$/.test(x)&&BigInt(x)<=9223372036854775807n;
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
export async function initGroups(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_groups(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title varchar(48) NOT NULL,
 creator uuid REFERENCES accounts(id) ON DELETE CASCADE, created_at timestamptz DEFAULT now())`);
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_members(
 gid uuid REFERENCES bc_groups(id) ON DELETE CASCADE,uid uuid REFERENCES accounts(id) ON DELETE CASCADE,
 joined timestamptz, seen bigint NOT NULL DEFAULT 0,PRIMARY KEY(gid,uid))`);
 await pool.query('CREATE INDEX IF NOT EXISTS bc_members_user ON bc_members(uid)');
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_group_text(
 id bigserial PRIMARY KEY,gid uuid REFERENCES bc_groups(id) ON DELETE CASCADE,
 sender uuid REFERENCES accounts(id) ON DELETE CASCADE, envelopes jsonb NOT NULL,created_at timestamptz DEFAULT now())`);
 await pool.query("ALTER TABLE bc_group_text ADD COLUMN IF NOT EXISTS retained boolean NOT NULL DEFAULT false");
 await pool.query('CREATE INDEX IF NOT EXISTS bc_group_recent ON bc_group_text(gid,id DESC)');
 const clean=async()=>{
  await pool.query("DELETE FROM bc_group_text WHERE NOT retained AND created_at<now()-interval '7 days'");
  await pool.query("DELETE FROM bc_groups g WHERE created_at<now()-interval '7 days' AND NOT EXISTS(SELECT 1 FROM bc_group_text t WHERE t.gid=g.id) AND NOT EXISTS(SELECT 1 FROM bc_members WHERE gid=g.id AND joined IS NOT NULL AND uid<>g.creator)");
 };
 await clean();setInterval(()=>clean().catch(()=>{}),3600000).unref();
}
function live(id){
 const room=calls.get(id);
 if(room){
  for(const [uid,p] of room)if(Date.now()-p.at>22000)room.delete(uid);
  if(!room.size)calls.delete(id);
 }
 return room?.size?room:null;
}
setInterval(()=>{for(const id of calls.keys())live(id);},10000).unref();
const allowed=`NOT EXISTS(SELECT 1 FROM bc_members m JOIN accounts a ON a.id=m.uid
 WHERE m.gid=g.id AND (a.suspended_at IS NOT NULL OR bc_blocked($1,m.uid)))`;
export async function groupAction(pool,user,b,validEncrypted,getIce){
 const uid=user.id,id=b.id,action=b.action;
 if(action==='list'){
  const {rows}=await pool.query(`SELECT g.id,g.title,owner.username AS owner,m.joined IS NULL AS invited,
   EXISTS(SELECT 1 FROM bc_group_text t WHERE t.gid=g.id AND t.id>m.seen AND t.sender<>$1 AND t.envelopes ? $1::uuid::text AND (t.retained OR t.created_at>now()-interval '7 days')) AS unread
   FROM bc_members m JOIN bc_groups g ON g.id=m.gid JOIN accounts owner ON owner.id=g.creator
   WHERE m.uid=$1 AND ${allowed} ORDER BY g.created_at DESC LIMIT 60`,[uid]);
  return {groups:rows.map(g=>({...g,online:g.invited?0:live(g.id)?.size||0}))};
 }
 if(action==='create'){
  const names=b.names,title=typeof b.title==='string'?b.title.trim():'';
  if(!title||title.length>48||!Array.isArray(names)||names.length<2||names.length>3||
   !names.every(x=>typeof x==='string'&&/^[a-z0-9_]{3,32}$/.test(x))||new Set(names).size!==names.length||names.includes(user.username))
   fail('Choose a name and 2 or 3 different usernames.');
  const result=await pool.query(`WITH people AS (
    SELECT id FROM accounts WHERE username=ANY($2::text[]) AND bc_can_contact($1,id,'dm') AND suspended_at IS NULL
   ), made AS (INSERT INTO bc_groups(title,creator) SELECT $3,$1 WHERE
    (SELECT count(*) FROM people)=cardinality($2::text[]) AND
    (SELECT count(*) FROM bc_members WHERE uid=$1)<60 AND NOT EXISTS(
     SELECT 1 FROM people p JOIN bc_members m ON m.uid=p.id GROUP BY p.id HAVING count(*)>=60)
    RETURNING id)
   INSERT INTO bc_members(gid,uid,joined) SELECT made.id,p.id,CASE WHEN p.id=$1 THEN now() END
   FROM made CROSS JOIN (SELECT id FROM people UNION SELECT $1::uuid) p RETURNING gid`,[uid,names,title]);
  if(!result.rowCount)fail('Unable to invite everyone. Check usernames, privacy settings and group limits.',403);
  return {id:result.rows[0].gid};
 }
 if(!uuid(id))fail('Invalid group.');
 if(action==='leave'){
  await pool.query('DELETE FROM bc_groups WHERE id=$1 AND creator=$2',[id,uid]);
  await pool.query('DELETE FROM bc_members WHERE gid=$1 AND uid=$2',[id,uid]);
  live(id)?.delete(uid);return {ok:true};
 }
 if(action==='hangup'){
  const room=live(id);
  if(room?.get(uid)?.token===b.token)room?.delete(uid);
  return {ok:true};
 }
 if(action==='accept'){
  const joined=await pool.query(`UPDATE bc_members me SET joined=now() FROM bc_groups g
    WHERE me.uid=$1 AND me.gid=$2 AND me.joined IS NULL AND g.id=me.gid AND ${allowed}
    AND bc_can_contact(g.creator,$1,'dm') RETURNING me.uid`,[uid,id]);
  if(!joined.rowCount)fail('Invitation unavailable.',403);return {ok:true};
 }
 const {rows:members}=await pool.query(`SELECT a.id,a.username,a.message_key AS key,bc_linked_keys(a.id) AS linked
   FROM bc_groups g JOIN bc_members me ON me.gid=g.id JOIN bc_members m ON m.gid=g.id
   JOIN accounts a ON a.id=m.uid
   WHERE g.id=$2 AND me.uid=$1 AND me.joined IS NOT NULL AND m.joined IS NOT NULL AND ${allowed}
   ORDER BY a.id`,[uid,id]);
 if(!members.length){live(id)?.delete(uid);fail('Group unavailable.',403);}
 if(action==='delete_message'){
  if(!validId(b.messageId)||!['me','everyone'].includes(b.scope))fail('Invalid deletion.');
  const params=[uid,id,b.messageId];
  const result=b.scope==='everyone'?
   await pool.query("DELETE FROM bc_group_text WHERE sender=$1 AND gid=$2 AND id=$3 RETURNING id",params):
   await pool.query("UPDATE bc_group_text SET envelopes=envelopes-($1::uuid::text) WHERE envelopes ? $1::uuid::text AND gid=$2 AND id=$3 RETURNING id",params);
  if(!result.rowCount)fail('Message unavailable.',404);
  if(b.scope==='me')await pool.query("DELETE FROM bc_group_text WHERE gid=$1 AND id=$2 AND envelopes='{}'::jsonb",[id,b.messageId]);
  return {ok:true};
 }
 if(action==='history'){
  if(b.before!=null&&!validId(b.before))fail('Invalid history page.');
  const result=await pool.query(`SELECT t.id,t.sender,t.created_at,CASE WHEN octet_length(t.envelopes->>$1::text)<=9000 THEN t.envelopes->>$1::text END AS payload
   FROM bc_group_text t WHERE t.gid=$2 AND t.envelopes ? $1::text AND (t.retained OR t.created_at>=now()-interval '7 days')
   AND NOT bc_blocked($1::uuid,t.sender) AND ($3::bigint IS NULL OR t.id<$3) ORDER BY t.id DESC LIMIT 61`,[uid,id,b.before??null]);
  const rows=result.rows.slice(0,60);
  if(rows.length&&b.read===true)await pool.query('UPDATE bc_members SET seen=GREATEST(seen,$3) WHERE gid=$1 AND uid=$2 AND seen<$3',[id,uid,rows[0].id]);
  return {members,hasMore:result.rows.length>60,items:rows.reverse(),online:live(id)?.size||0};
 }
 if(action==='payload'){
  if(typeof b.messageId!=='string'||!/^[1-9][0-9]{0,18}$/.test(b.messageId)||BigInt(b.messageId)>9223372036854775807n)fail('Invalid message.');
  const result=await pool.query(`SELECT t.envelopes->>$1::text AS payload FROM bc_group_text t JOIN bc_members m ON m.gid=t.gid AND m.uid=$1::uuid AND m.joined IS NOT NULL
    JOIN accounts a ON a.id=t.sender WHERE t.gid=$2 AND t.id=$3 AND t.envelopes ? $1::text AND (t.retained OR t.created_at>=now()-interval '7 days') AND a.suspended_at IS NULL AND NOT bc_blocked($1::uuid,t.sender)`,[uid,id,b.messageId]);
  if(!result.rows[0]?.payload)fail('Attachment unavailable.',404);
  return result.rows[0];
 }
 if(action==='send'){
  const sender=members.find(m=>m.id===uid),from=b.senderKey||sender?.key;
  if(!sender?.key||![sender.key,...sender.linked].includes(from)||members.length<2||!b.copies||Object.keys(b.copies).length!==members.length||
   members.some(m=>!m.key||!validDelivery(b.copies[m.id],from,[m.key,...m.linked],validEncrypted,!sender.linked.length&&!m.linked.length)||b.copies[m.id].length>960000))fail('Members changed. Refresh and try again.');
  const serialized=JSON.stringify(b.copies);
  const result=await withMediaQuota(pool,uid,Buffer.byteLength(serialized)+100,db=>db.query(`INSERT INTO bc_group_text(gid,sender,envelopes,retained)
   SELECT $1,$2,$3::jsonb,true WHERE NOT EXISTS(SELECT 1 FROM bc_members m WHERE m.gid=$1 AND m.joined IS NOT NULL
    AND m.uid<>$2 AND NOT bc_can_contact($2,m.uid,'dm'))
   AND NOT EXISTS(SELECT 1 FROM bc_members m WHERE m.gid=$1 AND m.joined IS NOT NULL
     AND to_jsonb(bc_linked_keys(m.uid)) IS DISTINCT FROM ($5::jsonb->(m.uid::text)))
   AND (SELECT array_agg(uid ORDER BY uid) FROM bc_members WHERE gid=$1 AND joined IS NOT NULL)=$4::uuid[] RETURNING id`,[id,uid,serialized,members.map(m=>m.id),JSON.stringify(Object.fromEntries(members.map(m=>[m.id,m.linked])))]));
  if(!result.rowCount)fail('Group membership or privacy changed.',403);
  return {ok:true};
 }
 if(!['join','poll','signal'].includes(action))fail('Unknown group action.');
 if(members.length<2)fail('Wait for someone to accept the invitation.');
 const iceServers=action==='join'?await getIce():null;
 if(action==='join'&&!iceServers)return null;
 const allowedCall=await pool.query(`SELECT 1 FROM bc_members a JOIN bc_members b ON a.gid=b.gid
 WHERE a.gid=$1 AND a.joined IS NOT NULL AND b.joined IS NOT NULL AND a.uid<>b.uid AND NOT bc_can_contact(a.uid,b.uid,'call') LIMIT 1`,[id]);
 const room=live(id)||new Map();
 if(allowedCall.rowCount){room.clear();fail('A member’s privacy settings prevent group calls.',403);}
 if(action==='join'){
  if(room.has(uid))fail('Already in this call on another tab.',409);
  if(room.size>=4)fail('Call full.',409);
  const token=randomUUID();
  room.set(uid,{token,events:[],at:Date.now()});calls.set(id,room);
  return {token,iceServers};
 }
 const self=room.get(uid);
 if(!self||self.token!==b.token)fail('Call ended.',410);
 self.at=Date.now();
 if(action==='signal'){
  const other=room.get(b.to);
  if(!other||other===self||other.token!==b.dest||other.events.length>=80||!['offer','answer','ice'].includes(b.kind)||!b.data||typeof b.data!=='object')fail('Peer unavailable.');
  other.events.push({from:uid,source:self.token,kind:b.kind,data:b.data});return {ok:true};
 }
 return {peers:members.filter(m=>m.id!==uid&&room.has(m.id)).map(m=>({id:m.id,username:m.username,token:room.get(m.id).token})),events:self.events.splice(0)};
}

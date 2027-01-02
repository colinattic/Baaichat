import {currentMessageM} from './message-retention.mjs';

const fail=(message,status=400)=>Object.assign(Error(message),{status});
const pageSize=50;

// Only exceptions to the regular inbox are stored. Each side of a chat
// controls a separate row. A preference never grants access to a message.
export async function initializeInbox(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS bc_dm_inbox (
  owner_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  peer_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  state text NOT NULL CHECK(state IN ('pinned','archived')),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,peer_id), CHECK(owner_id<>peer_id)
 )`);
}

const visible=`(m.sender=$1 OR m.recipient=$1) AND m.hidden_by IS DISTINCT FROM $1
 AND ${currentMessageM} AND a.suspended_at IS NULL AND NOT bc_blocked($1,a.id)`;
const joinPeer='JOIN accounts a ON a.id=CASE WHEN m.sender=$1 THEN m.recipient ELSE m.sender END';

export async function listInbox(pool,actor,{accountId,archived=false,page=0}={}){
 if(accountId!=null&&accountId!==actor)throw fail('Reload Messages for the current account.',409);
 if(typeof archived!=='boolean'||!Number.isSafeInteger(page)||page<0||page>2147483647)throw fail('Invalid inbox page.');
 // Compute both counts before slicing. Clamp the page when its last row moves.
 const {rows}=await pool.query(`WITH chats AS (
  SELECT a.id,a.username,a.red_verified,max(m.created_at) AS latest,
   count(*) FILTER (WHERE m.recipient=$1 AND m.read_at IS NULL)::int AS unread,
   COALESCE(i.state,'inbox') AS state,i.changed_at
  FROM private_test_messages m ${joinPeer}
  LEFT JOIN bc_dm_inbox i ON i.owner_id=$1 AND i.peer_id=a.id
  WHERE ${visible}
  GROUP BY a.id,i.state,i.changed_at
 ), totals AS (
  SELECT count(*) FILTER (WHERE state<>'archived')::int AS inbox_count,
   count(*) FILTER (WHERE state='archived')::int AS archive_count,
   COALESCE(sum(unread) FILTER (WHERE state='archived'),0)::int AS archive_unread,
   COALESCE(sum(unread) FILTER (WHERE state<>'archived'),0)::int AS inbox_unread,
   LEAST($3::int,GREATEST(0,(count(*) FILTER (WHERE (state='archived')=$2)-1)/$4::int))::int AS page
  FROM chats
 )
 SELECT t.*,c.username,c.red_verified,c.latest,c.unread,c.state,
  CASE WHEN c.id IS NOT NULL THEN bc_badge(c.id) END AS verification,
  CASE WHEN c.id IS NOT NULL THEN bc_dm_activity($1,c.id) END AS activity
 FROM totals t LEFT JOIN LATERAL (
  SELECT * FROM chats WHERE (state='archived')=$2
  ORDER BY CASE WHEN state='pinned' THEN changed_at END DESC NULLS LAST, latest DESC,id
  LIMIT $4 OFFSET t.page::bigint*$4
 ) c ON true
 ORDER BY CASE WHEN c.state='pinned' THEN c.changed_at END DESC NULLS LAST, c.latest DESC,c.id`,
 [actor,archived,page,pageSize]);
 const {inbox_count,archive_count,inbox_unread,archive_unread,page:actual}=rows[0];
 const contacts=rows.filter(r=>r.username!=null).map(({username,red_verified,verification,activity,latest,unread,state})=>
  ({username,red_verified,verification,activity,latest,unread,state}));
 return {contacts,archived,page:actual,pageSize,inboxCount:inbox_count,archiveCount:archive_count,
  inboxUnread:inbox_unread,archiveUnread:archive_unread};
}

export async function changeInbox(pool,actor,peer,{accountId,from,to}){
 if(accountId!==actor)throw fail('Reload Messages for the current account.',409);
 if(!['inbox','pinned','archived'].includes(from)||!['inbox','pinned','archived'].includes(to)||
    from===to||(from==='archived'&&to==='pinned')||actor===peer)throw fail('Invalid chat change.');
 // Compare the source state as part of the write, even on concurrent devices.
 const exists=`EXISTS(SELECT 1 FROM private_test_messages m ${joinPeer} WHERE a.id=$2 AND ${visible})`;
 const match=`owner_id=$1 AND peer_id=$2 AND state=$3 AND ${exists}`;
 let result;
 if(from==='inbox'){
  result=await pool.query(`INSERT INTO bc_dm_inbox(owner_id,peer_id,state)
   SELECT $1::uuid,$2::uuid,$3 WHERE ${exists} ON CONFLICT DO NOTHING`,[actor,peer,to]);
 }else if(to==='inbox'){
  result=await pool.query(`DELETE FROM bc_dm_inbox WHERE ${match}`,[actor,peer,from]);
 }else{
  result=await pool.query(`UPDATE bc_dm_inbox SET state=$4,changed_at=now() WHERE ${match}`,[actor,peer,from,to]);
 }
 if(!result.rowCount)throw fail('This chat changed or is no longer available. Check your inbox and try again.',409);
 return {ok:true};
}

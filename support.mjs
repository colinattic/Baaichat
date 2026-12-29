import { randomUUID } from 'node:crypto';

const categories = ['account','privacy','safety','billing','technical','feedback','deletion'];
const fail = (message,status=400)=>Object.assign(Error(message),{status});
const isId = x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(x);
const fields = 'id, category, subject, details, status, response, version, created_at, updated_at';
function content(value,min,max,label){
  if(typeof value!=='string'||value.trim().length<min||value.trim().length>max||value.includes('\0'))throw fail(label+' must be '+min+'–'+max+' characters.');
  return value.trim();
}
export async function initializeSupport(pool){
  await pool.query(`CREATE TABLE IF NOT EXISTS bc_support_tickets (
    id UUID PRIMARY KEY, owner UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(category IN ('account','privacy','safety','billing','technical','feedback','deletion')),
    subject TEXT NOT NULL CHECK(char_length(subject) BETWEEN 5 AND 120),
    details TEXT NOT NULL CHECK(char_length(details) BETWEEN 10 AND 2000),
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','answered','closed')),
    response TEXT CHECK(char_length(response) <= 2000),
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS bc_support_owner ON bc_support_tickets(owner, updated_at DESC)');
  await pool.query('CREATE INDEX IF NOT EXISTS bc_support_queue ON bc_support_tickets(status, created_at)');
}
export async function supportAction(pool,caller,b){
  if(!caller?.id)throw fail('Sign in required.',401);
  if(b.action==='list'){
    const r=await pool.query(`SELECT ${fields} FROM bc_support_tickets WHERE owner=$1 ORDER BY (status='open') DESC, updated_at DESC LIMIT 30`,[caller.id]);
    return {tickets:r.rows};
  }
  const admin=caller.red_verified===true&&caller.is_moderator===true;
  if(b.action==='admin_list'){
    if(!admin)throw fail('Support access denied.',403);
    const r=await pool.query(`SELECT t.*, a.username FROM bc_support_tickets t JOIN accounts a ON a.id=t.owner ORDER BY (t.status='open') DESC, t.updated_at DESC LIMIT 100`);
    return {tickets:r.rows.map(({owner,...ticket})=>ticket)};
  }
  if(b.action==='create'){
    if(!categories.includes(b.category))throw fail('Choose a support category.');
    const subject=content(b.subject,5,120,'Subject'), details=content(b.details,10,2000,'Details');
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[caller.id]);
      const {rows}=await client.query("SELECT count(*) FILTER (WHERE status='open')::int AS open, count(*) FILTER (WHERE created_at>now()-interval '1 day')::int AS recent FROM bc_support_tickets WHERE owner=$1",[caller.id]);
      if(rows[0].open>=4||rows[0].recent>=8)throw fail('You have reached the request limit. Check your existing requests before opening another.',429);
      const r=await client.query(`INSERT INTO bc_support_tickets(id,owner,category,subject,details) VALUES($1,$2,$3,$4,$5) RETURNING ${fields}`,[randomUUID(),caller.id,b.category,subject,details]);
      await client.query('COMMIT');return {ticket:r.rows[0]};
    }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
  }
  if(!isId(b.id)||!Number.isInteger(b.version)||b.version<1||b.version>2147483646)throw fail('Invalid request reference.');
  if(b.action==='close'){
    const r=await pool.query(`UPDATE bc_support_tickets SET status='closed',updated_at=now(),version=version+1 WHERE id=$1 AND owner=$2 AND version=$3 AND status<>'closed' RETURNING ${fields}`,[b.id,caller.id,b.version]);
    if(!r.rowCount)throw fail('Request unavailable or changed. Refresh your requests.',409);
    return {ticket:r.rows[0]};
  }
  if(b.action==='admin_reply'){
    if(!admin)throw fail('Support access denied.',403);
    const response=content(b.response,3,2000,'Response');
    const r=await pool.query(`UPDATE bc_support_tickets SET status='answered', response=$2, updated_at=now(),version=version+1 WHERE id=$1 AND version=$3 AND status='open' RETURNING ${fields}`,[b.id,response,b.version]);
    if(!r.rowCount)throw fail('Request was already answered or closed. Refresh the queue.',409);
    return {ticket:r.rows[0]};
  }
  throw fail('Invalid action.');
}

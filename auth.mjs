import pg from 'pg';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const hash=x=>createHash('sha256').update(x).digest('hex');
const secure=process.env.NODE_ENV==='production'||process.env.RENDER==='true';
const cookieName=secure?'__Host-baaichat':'baaichat';
const pool=process.env.DATABASE_URL?new pg.Pool({connectionString:process.env.DATABASE_URL,max:5,connectionTimeoutMillis:5000,idleTimeoutMillis:20000}):null;
export const available=!!pool;
const selectCookie=req=>(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.split('=')[1];
const cookie=(res,value,age)=>res.setHeader('Set-Cookie',cookieName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''));
export async function initialize(){if(!pool)return;
await pool.query('CREATE TABLE IF NOT EXISTS accounts (id uuid PRIMARY KEY, username varchar(32) UNIQUE NOT NULL, password_hash varchar(128) NOT NULL, salt varchar(64) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())');
await pool.query('CREATE TABLE IF NOT EXISTS sessions (token_hash varchar(64) PRIMARY KEY, account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL)');
await pool.query('CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions (expires_at)');
setInterval(()=>pool.query('DELETE FROM sessions WHERE expires_at < now()').catch(()=>{}),3600000).unref();}
export async function user(req){if(!pool)return null;const t=selectCookie(req);if(!t||!/^[a-f0-9]{64}$/.test(t))return null;const r=await pool.query('SELECT a.id,a.username FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=$1 AND s.expires_at>now()',[hash(t)]);return r.rows[0]||null;}
let concurrent=0;
async function passwordHash(password,salt){if(concurrent>=4)throw Object.assign(Error('Try again shortly'),{status:429});concurrent++;try{return await derive(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024});}finally{concurrent--;}}
const limits=new Map();
function limit(req,name){const now=Date.now();for(const [k,v] of limits)if(v.until<now)limits.delete(k);const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'unknown').split(',').at(-1).trim();for(const [key,max] of [['ip:'+ip,15],['name:'+name,8]]){let x=limits.get(key);if(!x){if(limits.size>10000)throw Object.assign(Error('Try again shortly'),{status:429});x={n:0,until:now+600000};limits.set(key,x);}if(++x.n>max)throw Object.assign(Error('Too many attempts. Try again later.'),{status:429});}}
export async function account(req,res,b){
if(!pool)throw Object.assign(Error('Account registration is not configured'),{status:503});
if(b.action==='me')return {user:await user(req)};
if(b.action==='logout'){const t=selectCookie(req);if(t)await pool.query('DELETE FROM sessions WHERE token_hash=$1',[hash(t)]);cookie(res,'',0);return {ok:true};}
if(!['register','login'].includes(b.action))throw Object.assign(Error('Invalid action'),{status:400});
const username=typeof b.username==='string'?b.username.trim().toLowerCase():'',password=b.password;
if(!/^[a-z0-9_]{3,32}$/.test(username)||typeof password!=='string'||password.length<12||password.length>128)throw Object.assign(Error('Use a username of 3–32 letters, numbers or underscores and a password of 12–128 characters.'),{status:400});
limit(req,username);let a;
if(b.action==='register'){
const salt=randomBytes(16).toString('hex'),passwordHashHex=(await passwordHash(password,salt)).toString('hex');const r=await pool.query('INSERT INTO accounts(id,username,password_hash,salt) VALUES(gen_random_uuid(),$1,$2,$3) ON CONFLICT(username) DO NOTHING RETURNING id,username',[username,passwordHashHex,salt]);if(!r.rowCount)throw Object.assign(Error('Username unavailable'),{status:409});a=r.rows[0];
}else{const r=await pool.query('SELECT id,username,password_hash,salt FROM accounts WHERE username=$1',[username]);a=r.rows[0];const candidate=await passwordHash(password,a?.salt||'dummy-fixed-salt');if(!a||!timingSafeEqual(candidate,Buffer.from(a.password_hash,'hex')))throw Object.assign(Error('Invalid username or password'),{status:401});}
const t=randomBytes(32).toString('hex');await pool.query('INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval \'7 days\')',[hash(t),a.id]);cookie(res,t,604800);return {user:{id:a.id,username:a.username}};
}

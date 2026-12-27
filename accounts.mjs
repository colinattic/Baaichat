import pg from 'pg';
import {randomBytes,scrypt as scryptCb,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(scryptCb);
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
const hash=t=>createHash('sha256').update(t).digest('hex');
export async function initAccounts(){
 await pool.query('CREATE TABLE IF NOT EXISTS baai_users (id bigserial PRIMARY KEY,email text UNIQUE NOT NULL,salt text NOT NULL,password_hash text NOT NULL)');
 await pool.query('CREATE TABLE IF NOT EXISTS baai_sessions (token_hash text PRIMARY KEY,user_id bigint NOT NULL REFERENCES baai_users(id) ON DELETE CASCADE,expires timestamptz NOT NULL)');
}
const cookie=(t,age)=>'baai_session='+t+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age;
const limits=new Map();
export async function account(req,res,path,body,json){
 const t=(req.headers.cookie||'').match(/(?:^|;\s*)baai_session=([a-f0-9]{64})(?:;|$)/)?.[1];
 if(path==='/api/account/me'&&req.method==='GET'){
 const r=t?await pool.query('SELECT u.email FROM baai_sessions s JOIN baai_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires>now()',[hash(t)]):{rows:[]};
 return json(res,r.rows.length?200:401,r.rows[0]||{error:'Sign in required'});
 }
 if(req.method!=='POST'||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'||!req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Invalid request'});
 if(path==='/api/account/logout'){if(t)await pool.query('DELETE FROM baai_sessions WHERE token_hash=$1',[hash(t)]);res.setHeader('Set-Cookie',cookie('',0));return json(res,200,{ok:true});}
 if(!['/api/account/signup','/api/account/login'].includes(path))return json(res,404,{error:'Not found'});
 const now=Date.now();for(const [k,v] of limits)if(v.until<now)limits.delete(k);
 const ip=req.socket.remoteAddress||'unknown';const l=limits.get(ip)||{count:0,until:now+60000};limits.set(ip,l);if(++l.count>12)return json(res,429,{error:'Try again later'});
 let b;try{b=await body(req)}catch{return json(res,400,{error:'Invalid request'});}
 const email=typeof b?.email==='string'?b.email.trim().toLowerCase():'',p=b?.password;
 if(email.length>254||!/^\S+@\S+\.\S+$/.test(email)||typeof p!=='string'||p.length<12||p.length>128)return json(res,400,{error:'Enter a valid email and password of 12–128 characters'});
 let id;
 if(path.endsWith('/signup')){
 const salt=randomBytes(16).toString('hex'),digest=(await scrypt(p,salt,64)).toString('hex');
 const r=await pool.query('INSERT INTO baai_users(email,salt,password_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',[email,salt,digest]);if(!r.rows.length)return json(res,409,{error:'Unable to register with this email'});id=r.rows[0].id;
 }else{
 const r=await pool.query('SELECT id,salt,password_hash FROM baai_users WHERE email=$1',[email]),u=r.rows[0];
 const digest=await scrypt(p,u?.salt||'00000000000000000000000000000000',64);
 if(!u||!timingSafeEqual(digest,Buffer.from(u.password_hash,'hex')))return json(res,401,{error:'Invalid email or password'});id=u.id;
 }
 const token=randomBytes(32).toString('hex');
 await pool.query('DELETE FROM baai_sessions WHERE expires<=now()');
 await pool.query("INSERT INTO baai_sessions(token_hash,user_id,expires) VALUES($1,$2,now()+interval '7 days')",[hash(token),id]);
 res.setHeader('Set-Cookie',cookie(token,604800));return json(res,200,{email});
}

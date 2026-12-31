// Isolated in-memory PostgreSQL check. No live account, connection or media needed.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {initializeSocial,social,readPostPhoto,readCommentMedia} from '../social.mjs';
import {initializePrivacy} from '../privacy.mjs';
import {initializeVerification} from '../verification.mjs';
import {readClip,uploadClip} from '../clips.mjs';
const {PGlite}=await import(process.env.BAAICHAT_PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
async function query(sql,params=[]){
 const r=await db.query(sql,params);
 // Match the pg driver's string representation of BIGSERIAL identifiers.
 for(const row of r.rows)if(row.id!=null)row.id=String(row.id);
 return {...r,rowCount:r.rows.length||r.affectedRows};
}
const pool={query,connect:async()=>({query,release(){}})};
const owner={id:randomUUID(),username:'author'};
const follower={id:randomUUID(),username:'reader'};
const other={id:randomUUID(),username:'visitor'};
const admin={id:randomUUID(),username:'colinattic',is_moderator:true,red_verified:true};
const call=(actor,action,args={})=>social(pool,actor,{action,...args});
const feed=async(actor,options={})=>(await call(actor,'feed',options)).posts;
const profile=async(actor,username='author')=>(await call(actor,'profile',{username})).profile;
const lookup=(actor,postId)=>feed(actor,{mode:'post',postId});
const publish=(audience,body)=>call(owner,'post',{audience,body});
function video(){
 const b=Buffer.alloc(128);
 for(const [at,type,length] of [[0,'ftyp',16],[16,'moov',100],[24,'mvhd',28],[52,'trak',64],
   [60,'mdia',56],[68,'mdhd',28],[96,'hdlr',20],[116,'mdat',12]]){
  b.writeUInt32BE(length,at);b.write(type,at+4);
 }
 for(const at of [24,68]){b.writeUInt32BE(1000,at+20);b.writeUInt32BE(2000,at+24);}
 b.write('vide',112);return b;
}
try{
 await db.exec(`
  CREATE TABLE accounts(id uuid PRIMARY KEY,username text UNIQUE,red_verified boolean DEFAULT false,
   is_moderator boolean DEFAULT false,red_verified_month date,suspended_at timestamptz,
   created_at timestamptz DEFAULT '2026-11-30T23:59:00Z');
  CREATE TABLE private_test_messages(recipient uuid,sender uuid,read_at timestamptz,created_at timestamptz,retained boolean DEFAULT false,hidden_by uuid[] DEFAULT '{}');
 `);
 for(const actor of [owner,follower,other,admin])await query('INSERT INTO accounts(id,username) VALUES ($1,$2)',[actor.id,actor.username]);
 await initializeSocial(pool);
 await query("INSERT INTO social_posts(author,body) VALUES ($1,'Existing post')",[owner.id]);
 await initializePrivacy(pool);
 await initializePrivacy(pool);
 await initializeVerification(pool);
 await query("UPDATE accounts SET red_verified=true,is_moderator=true,red_verified_month='2026-12-01' WHERE id=$1",[admin.id]);
 const red=await profile(other,admin.username);
 assert.equal(red.joined_month,'November 2026');
 assert.equal(red.verified_month,'December 2026');
 assert.equal(red.based_in,'United Kingdom');
 await query(`INSERT INTO verification_applications(account_id,label,kind,status,reviewed_at)
  VALUES($1,'Author','gray','approved','2026-12-01T00:01:00Z')`,[owner.id]);
 const info=await profile(other);
 assert.equal(info.verified_month,'December 2026');
 assert.equal(info.based_in,null);
 assert(!('created_at' in info||'reviewed_at' in info));
 await query("UPDATE verification_applications SET status='revoked'");
 assert.equal((await profile(other)).verified_month,null);
 assert.equal((await feed(other))[0].body,'Existing post');
 for(const value of [null,'',true,{},['public'],'other'])await assert.rejects(publish(value,'bad'),{status:400});
 assert.equal((await publish(undefined,'Legacy')).audience,'public');
 const pub=await publish('public','#publictag');
 const limited=await publish('followers','#followtag');
 const self=await publish('only_me','#hidden');
 await call(follower,'follow',{username:owner.username,active:true});
 assert.deepEqual((await Promise.all([owner,follower,other].map(a=>profile(a)))).map(p=>p.posts),[5,4,3]);
 for(const actor of [owner,follower,other]){
  const expected=actor===owner?5:actor===follower?4:3;
  assert.equal((await feed(actor)).length,expected);
  assert.equal((await feed(actor,{mode:'profile',username:owner.username})).length,expected);
  assert.equal((await call(actor,'discover_feed',{kind:'recommended'})).posts.length,expected);
  assert.equal((await call(actor,'discover_feed',{kind:'latest',q:'#followtag'})).posts.length,0);
  assert.deepEqual((await call(actor,'discover_summary')).topics.map(t=>t.tag),['publictag']);
 }
 assert.equal((await lookup(other,limited.id)).length,0);
 assert.equal((await lookup(follower,self.id)).length,0);
 assert.equal((await lookup(admin,self.id)).length,0);
 for(const action of ['like','save','comment','comments'])await assert.rejects(call(other,action,{postId:limited.id,body:'text',active:true}),{status:404});
 assert.equal((await call(other,'report',{postId:limited.id,reason:'Spam'})).submitted,false);
 await call(follower,'save',{postId:limited.id,active:true});
 await call(follower,'like',{postId:limited.id,active:true});
 const {id:commentId}=await call(follower,'comment',{postId:limited.id,body:'visible comment'});
 await call(owner,'like_comment',{postId:limited.id,commentId,active:true});
 assert.equal((await call(follower,'notifications',{list:true})).items.length,1);
 assert.equal((await call(follower,'comments',{postId:limited.id})).comments.length,1);
 await query("UPDATE social_comments SET media='photo'::bytea,media_type='image/jpeg' WHERE id=$1",[commentId]);
 await query("UPDATE social_posts SET photo_jpeg='photo'::bytea WHERE id IN ($1,$2)",[limited.id,self.id]);
 assert(await readPostPhoto(pool,limited.id,follower));
 assert(await readCommentMedia(pool,commentId,follower));
 assert.equal(await readPostPhoto(pool,self.id,admin),null);
 assert.equal(await readPostPhoto(pool,limited.id,admin),null);
 assert.equal(await readCommentMedia(pool,commentId,other),null);
 assert.equal((await call(follower,'report',{postId:limited.id,reason:'Spam'})).submitted,true);
 assert(await readPostPhoto(pool,limited.id,admin));
 const queue=await call(admin,'mod_list');
 assert(queue.posts.some(p=>p.id===limited.id));
 assert(!queue.posts.some(p=>p.id===self.id));
 const retry=randomUUID();
 const clip=choice=>uploadClip(pool,owner,'Clip',video(),'video/mp4',retry,choice);
 const saved=await clip('followers');
 assert.equal((await clip('followers')).id,saved.id);
 await assert.rejects(clip('only_me'),{status:409});
 const movie=await uploadClip(pool,owner,'Private',video(),'video/mp4',null,'only_me');
 await assert.rejects(readClip(pool,movie.id,admin),{status:404});
 await assert.rejects(readClip(pool,saved.id,other),{status:404});
 assert.equal((await feed(follower,{mode:'clips'})).length,1);
 const stream=(await readClip(pool,saved.id,follower,'bytes=0-30')).stream();
 await call(follower,'follow',{username:owner.username,active:false});
 await assert.rejects(stream.next(),{status:404});
 assert.equal((await feed(follower,{mode:'saved'})).length,0);
 assert.equal((await call(follower,'notifications',{list:true})).items.length,0);
 assert.equal(await readPostPhoto(pool,limited.id,follower),null);
 assert.equal(await readCommentMedia(pool,commentId,follower),null);
 assert.equal((await lookup(follower,saved.id)).length,0);
 await query("UPDATE accounts SET private_profile=true WHERE id=$1",[owner.id]);
 const stale=await publish('public','Private account');
 assert.equal(stale.audience,'followers');
 const privateRetry=randomUUID();
 const sendPrivateClip=()=>uploadClip(pool,owner,'New clip',video(),'video/mp4',privateRetry,'public');
 const privateVideo=await sendPrivateClip();
 assert.equal(privateVideo.audience,'followers');
 assert.deepEqual(await sendPrivateClip(),privateVideo);
 assert.equal((await lookup(other,pub.id)).length,0);
 await call(other,'follow',{username:owner.username,active:true});
 assert.equal((await lookup(other,stale.id)).length,0);
 await query("UPDATE accounts SET private_profile=false WHERE id=$1",[owner.id]);
 assert.equal((await lookup(other,stale.id)).length,0);
 assert.equal((await lookup(other,pub.id)).length,1);
 await query("INSERT INTO account_blocks(blocker,blocked) VALUES ($1,$2)",[owner.id,other.id]);
 assert.equal((await feed(other)).length,0);
 await assert.rejects(profile(other),{status:404});
 console.log('Post audiences, media, discovery, notifications, profile months and country checks passed.');
}finally{await db.close();}

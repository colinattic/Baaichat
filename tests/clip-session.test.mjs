import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../feed.js',import.meta.url),'utf8');
const factory=source.slice(source.indexOf('function createClipSession'),source.indexOf('const clipSession='));
const clip=(id,username,body='')=>({id:String(id),username,body});
function setup(){
 const store=new Map(),env={document:{hidden:false},time:0,performance:{now:()=>env.time},
  sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
 const s=vm.runInNewContext(factory+'createClipSession()',env);
 s.start('user');
 return {env,s,store};
}
test('watching or liking a clip raises related creators and topics, with unseen items first',()=>{
 const {s}=setup();
 const rows=[clip(1,'other'),clip(2,'match','#sea'),clip(3,'sam'),clip(4,'sam','#sea')];
 s.record(rows[3],9,10);
 assert.deepEqual(s.rank(rows).map(x=>x.id).join(), '3,2,1,4');
 s.reset();rows[3].liked=true;
 assert.equal(s.rank(rows)[0],rows[2]);
 rows[3].liked=false;
 s.record(rows[3],1,20,true);
 assert.equal(s.rank(rows)[0],rows[0]);
 assert.equal(s.rank(rows).at(-1),rows[3]);
});
test('an unfamiliar creator gets space even with zero engagement',()=>{
 const {s}=setup();
 const fresh=clip(10,'new');
 const crowd=Array.from({length:9},(_,i)=>({...clip(i,'f'+i),followed:true,likes:500}));
 assert.equal(s.rank([...crowd,fresh])[4],fresh);
 const two=[clip(1,'a'),clip(2,'a'),clip(3,'b')];
 assert.equal(s.rank(two)[1],two[2]);
});
test('Not interested, Undo, Latest, reload, explicit shared links and account separation',()=>{
 const {s,store}=setup(),a=clip(1,'a'),b=clip(2,'b'),rows=[a,b];
 s.record(b,10,10);s.dismiss(a);
 s.start('user');
 assert.equal(s.rank(rows).length,1);
 assert.ok(s.rank(rows,null,rows,'1').includes(a));
 s.dismiss(a,false);assert.equal(s.rank(rows)[0],a);
 s.dismiss(a);
 s.start('user',false);assert.equal(s.rank(rows),rows);
 s.start('other');assert.equal(store.size,0);
 assert.equal(s.rank(rows).length,2);
 s.dismiss(a);s.reset();assert.equal(s.rank(rows).length,2);
});
test('watch signals ignore seeking, hidden, paused and offscreen time and respect reset',()=>{
 const {s,env,store}=setup();
 const v=Object.assign(new EventTarget(),{duration:10,playbackRate:1,currentTime:0});
 const p=clip(6,'sam');
 let visible=false;
 const leave=s.observe(v,p,()=>visible);
 function tick(pos){env.time+=500;v.currentTime=pos;v.dispatchEvent(new Event('timeupdate'))}
 tick(0);tick(.5);visible=true;tick(1);tick(9);env.document.hidden=true;tick(9.5);
 env.document.hidden=false;v.paused=true;tick(1);v.paused=false;v.seeking=true;tick(3);
 v.seeking=false;leave();assert.equal(store.size,0);
 tick(0);tick(.5);leave();assert.equal(JSON.parse([...store.values()][0]).history[0][1],-4);
 for(let i=0;i<=20;i++)tick(i/2);
 assert.equal(JSON.parse([...store.values()][0]).history[0][1],5);
 s.reset();leave();assert.equal(store.size,0);
});
test('Load more retains the server cursor when the oldest clip moves up',async()=>{
 const {s}=setup(),requests=[],button={append(){}};
 const rows=[clip(3,'a'),clip(2,'a'),clip(1,'b')];
 const env={mode:'clips',busy:false,more:false,posts:[],params:new URLSearchParams(),clipSession:s,
  clipCursor:null,clipContext:[],$:()=>button,setStatus:m=>assert.equal(m,''),render(){},renderPost(){},syncSponsors(){},
  api:async(_,data)=>{requests.push(data);return {posts:data.before?[]:rows.slice(),more:false}}};
 vm.runInNewContext(source.slice(source.indexOf('async function loadFeed('),source.indexOf("$('refresh').onclick=")),env);
 await env.loadFeed();assert.equal(env.posts.at(-1).id,'2');
 await env.loadFeed(true);assert.equal(requests[1].before,'1');
});
test('a quick skip lowers similar clips, a paused session never records it',()=>{
 const {s,store}=setup();
 const a=clip(1,'a'),b=clip(2,'b'),skipped=clip(3,'a');
 s.start('user',false);
 s.record(skipped,1,10,true);
 assert.equal(store.size,0);
 s.start('user');
 assert.equal(s.rank([a,b,skipped])[0],a);
 s.record(skipped,1,10,true);
 assert.equal(s.rank([a,b,skipped])[0],b);
 s.reset();
 assert.equal(s.rank([a,b,skipped])[0],a);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../feed.js',import.meta.url),'utf8');
const load=source.slice(source.indexOf('async function loadFeed('),source.indexOf("$('refresh').onclick="));
const clip=id=>({id,has_clip:true});
function feed(target,lookup){
 const clipCards=new WeakMap(),opened=[],queries=[];
 const box={children:[],append(card){this.children.push(card)}};
 function renderPost(p){
  const card={scrollIntoView(){}};
  if(p.has_clip&&!p.removed)clipCards.set(card,{p});
  return card;
 }
 const context={
  mode:'clips',params:new URLSearchParams({clip:target}),busy:false,posts:[],more:false,
  clipCards,clipSession:{rank:items=>items},clipCursor:null,syncSponsors(){},
  $:()=>box,document:{body:{classList:{remove(){}}},querySelector:()=>null},renderPost,
  setStatus:message=>{context.status=message},
  render:()=>{box.children=context.posts.map(renderPost)},
  watchClip:card=>opened.push(clipCards.get(card).p.id),
  api:async(_,query)=>{
   queries.push(query);
   if(query.mode==='post')return {posts:lookup?[lookup]:[]};
   return {posts:query.before?[clip('2'),clip('1')]:[clip('4'),clip('3')],more:!query.before};
  }
 };
 vm.runInNewContext(load,context);
 return {context,opened,queries};
}

test('a B-Clip link opens the selected ID once, even when it is not the first post',async()=>{
 const {context,opened,queries}=feed('3');
 await context.loadFeed();
 assert.deepEqual(opened,['3']);
 assert.equal(queries.length,1);
 await context.loadFeed();
 assert.deepEqual(opened,['3']);
});

test('an older clip is checked through the post API and appears once across pages',async()=>{
 const {context,opened,queries}=feed('1',clip('1'));
 await context.loadFeed();
 assert.deepEqual(opened,['1']);
 assert.equal(queries[1].mode,'post');
 assert.equal(queries[1].postId,'1');
 await context.loadFeed(true);
 assert.equal(queries[2].before,'3');
 assert.deepEqual(Array.from(context.posts,x=>x.id),['1','4','3','2']);
});

test('unavailable, non-video or malformed links never open another clip',async()=>{
 for(const [id,match] of [['1',null],['1',{id:'1',has_clip:false}],['1',{...clip('1'),removed:true}],['bad',null]]){
  const {context,opened,queries}=feed(id,match);
  await context.loadFeed();
  assert.deepEqual(opened,[]);
  assert.match(context.status,/unavailable or private/);
  if(id==='bad')assert.equal(queries.length,1);
 }
});

test('entering B-Clips opens the first ranked clip once, never again on append or refresh',async()=>{
 const {context,opened}=feed('unused');
 context.params.delete('clip');
 context.clipSession.rank=rows=>rows.reverse();
 await context.loadFeed(false,true);
 assert.deepEqual(opened,['3']);
 await context.loadFeed(true);
 await context.loadFeed();
 assert.deepEqual(opened,['3']);
});

test('after publishing, the new clip opens even if another ranks first',async()=>{
 const {context,opened}=feed('unused');
 context.params=new URLSearchParams({published:'3'});
 await context.loadFeed(false,true);
 assert.deepEqual(opened,['3']);
});

test('an empty B-Clips tab stays usable without launching a blank player',async()=>{
 const {context,opened}=feed('unused');
 context.params.delete('clip');
 context.api=async()=>({posts:[],more:false});
 await context.loadFeed(false,true);
 assert.deepEqual(opened,[]);
 assert.equal(context.status,'');
});

// Isolated player for the already-authorized posts on this page.
export async function openPlayer(cards, selected, create, order){
 const host=document.createElement('dialog');
 host.className='clipViewer';
 host.setAttribute('aria-label','B-Clips');
 const mount=document.createElement('div');
 host.append(mount);
 const root=mount.attachShadow({mode:'open'});
 const $=id=>root.getElementById(id);
 const icons={
 plus:'M5 12h14M12 5v14',star:'M10 4c0 5 3 8 8 8-5 0-8 3-8 9 0-6-3-9-8-9 5 0 8-3 8-8ZM19 2v6m-3-3h6',
 people:'M14 21v-1c0-6-12-6-12 0v1M12 7.7A4 4 0 1 1 4 7.7a4 4 0 1 1 8 0ZM16 4a4 4 0 0 1 0 8m1 3c3 0 5 2 5 5v1',
 save:'M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4.6L5 21Z',
 tune:'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 wave:'M2 10v4M6 7v10M10 3v18M14 8v8M18 5v14M22 10v4',
 heart:'M12 21S2 15 2 8.6C2 3.5 8.3 1 12 6c3.7-5 10-2.5 10 2.6C22 15 12 21 12 21Z',
 chat:'M21.5 11.5a9.3 9.3 0 0 1-9.5 9.2c-1.4 0-2.8-.3-4-.8l-5 1.3 1.2-4.7a9 9 0 0 1-1.7-5 9.5 9.3 0 0 1 19 0ZM8 10h8m-8 4h5',
 send:'M21.5 3 2.4 10.5l7.7 3.3L13.7 22l7.8-19Zm0 0L10.1 13.8',
 play:'M6 4.5Q6 3 7.5 3.8L20 11.3q1 .7 0 1.4L7.5 20.2Q6 21 6 19.5Z',
 pause:'M5 4h4v16H5ZM15 4h4v16h-4Z',more:'M4 12h.01M12 12h.01M20 12h.01',close:'M6 6l12 12M18 6 6 18',
 prev:'M15 5l-7 7 7 7',next:'M9 5l7 7-7 7',
 pin:'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
 muted:'M3 9h4l5-5v16l-5-5H3zM16 10l5 5m-5 0 5-5',
 sound:'M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12',
 expand:'M9 4H4v5M15 4h5v5M9 20H4v-5m11 5h5v-5',collapse:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
 up:'M12 20V4m-7 7 7-7 7 7',check:'M4 12l5 5L20 6',clock:'M12 7v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0'
};

 const svg=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[k]+'"'+(k==='more'?' stroke-width="3.6"':'')+'/></svg>';
 const style=document.createElement('link');
 style.rel='stylesheet';style.href='/clips-player.css';
 const ready=new Promise((ok,fail)=>{style.onload=ok;style.onerror=fail});
 const shell=document.createElement('div');
 shell.className='shell';
 // The template is constant. All member text goes through textContent.
 shell.innerHTML=`
<div id="light"></div>
<header class="topbar">
<div class="brand">
<button class="iconOnly exit" id="exit" aria-label="Back to feed"><i data-svg="prev"></i></button><div class="wordmark">baai<span>chat</span>.</div><span class="bar"></span><span class="label">B-Clips</span>
</div>
<nav class="tabs" aria-label="B-Clips filters"><button data-tab="all"><i data-svg="star"></i>All clips</button><button data-tab="following"><i data-svg="people"></i>Following</button><button data-tab="saved"><i data-svg="save"></i>Saved</button></nav>
<div class="end"><button class="primary" id="create" aria-label="Create B-Clip"><i data-svg="plus"></i><span>Add clip</span></button><button class="iconOnly prefs" id="prefs" aria-label="Settings"><i data-svg="tune"></i></button></div>
</header>
<div id="empty" hidden><div id="emptyIcon"></div><h2 id="emptyTitle"></h2><p id="emptyNote"></p><button class="primary" id="back">All clips</button></div>
<main class="stage" id="stage" aria-label="Clip player">
<button class="wing" id="prev"></button>
<article class="player" id="player" tabindex="-1" autofocus aria-label="B-Clip">
<video id="video" muted playsinline loop preload="auto"></video>
<div class="overlay">
<div class="meta"><div class="location"><span id="place"></span></div><button id="sound" class="iconOnly"></button><button id="options" class="iconOnly" aria-label="More options"><i data-svg="more"></i></button></div>
<div id="buffering" role="status" aria-label="Loading video" hidden></div>
<div id="paused" hidden class="glass"><i data-svg="play"></i></div>
<div id="burst"><i data-svg="heart"></i></div>
<div class="rail">
<button id="like" aria-label="Like"><i data-svg="heart"></i><span id="count"></span></button>
<button id="comment" aria-label="Comments" aria-haspopup="dialog"><i data-svg="chat"></i><span id="ncomments"></span></button>
<button id="save" aria-label="Save"><i data-svg="save"></i><span id="saveLabel">Save</span></button>
<button id="share" aria-label="Share clip"><i data-svg="send"></i><span>Share</span></button>
</div>
<div class="byline"><div class="creator"><a id="pic" class="avatar"></a><div id="name" class="handle"></div><button class="follow" id="follow">Follow</button></div>
<p class="caption" id="caption"></p>
<div class="soundline"><button id="showPost">View post</button></div></div>
<div class="controls"><button class="iconOnly" id="play"></button><input type="range" id="seek" min="0" max="1000" value="0" aria-label="Seek"><span id="timer">0:00</span><button class="iconOnly" id="focus" aria-label="Focus mode"><i data-svg="expand"></i></button></div>
</div>
</article>
<button class="wing" id="next"></button>
<div role="status" id="notice"></div>
</main>
<nav class="strip" id="strip" aria-label="Choose clip"></nav>
<dialog id="panel" aria-labelledby="panelTitle"><div class="sheethead"><h2 id="panelTitle"></h2><button id="close" aria-label="Close" class="iconOnly"><i data-svg="close"></i></button></div><div id="contents"></div></dialog>
`;
 root.append(style,shell);
 document.body.append(host);
 try{await ready}catch(error){host.remove();throw error}
 if(!selected.article.isConnected){host.remove();return}
 root.querySelectorAll('[data-svg]').forEach(i=>i.outerHTML=svg(i.dataset.svg));
 const el=(tag,cn,value)=>{const x=document.createElement(tag);x.className=cn;if(value!==undefined)x.textContent=value;return x};
 const panel=$('panel'),contents=$('contents'),seek=$('seek'),reduce=matchMedia('(prefers-reduced-motion:reduce)').matches;
 let vid=$('video'),c,pos=0,items=[],muted=true,rate=1,tap,delay,tab='all',resume=false,auto=!reduce;
 const personalized=order?.title==='For You';
 const label=order?.title||'All clips';
 root.querySelector('[data-tab=all]').lastChild.textContent=label;
 $('back').textContent=label;
 let leaveClip,loading=false,pageRequest=null;
 const player=$('player'),previews=new Map();
 let offset=0,departing=null;
 const translate=y=>'translate3d(0,'+y+'px,0)';
 function release(v){
  v.pause();v.remove();v.removeAttribute('src');v.load();
 }
 function clearPreviews(){
  for(const v of previews.values())release(v);
  previews.clear();
 }
 // Reuse a neighbor's buffered video as the active one, without another src assignment.
 function swapVideo(item,dir){
  const previous=vid,v=previews.get(item)||el('video','');
  previews.delete(item);
  clearPreviews();
  if(departing){release(departing);departing=null}
  previous.onplay=previous.onpause=previous.onvolumechange=previous.ontimeupdate=previous.onerror=previous.onloadedmetadata=null;
  previous.onwaiting=previous.onplaying=null;
  $('buffering').hidden=true;
  previous.removeAttribute('id');previous.classList.add('outgoing');
  v.classList.remove('still','queued');v.removeAttribute('aria-hidden');
  v.id='video';v.muted=muted;v.playsInline=true;v.loop=true;v.playbackRate=rate;
  v.preload='auto';if(!v.hasAttribute('src')||v.error)v.src=item.video.src;
  v.style.transform='';v.setAttribute('aria-label','Clip by '+item.p.username);
  if(v.parentNode!==player)player.insertBefore(v,player.firstChild);
  vid=v;
  if(dir&&!reduce&&previous.hasAttribute('src')){
   const height=player.clientHeight,remaining=1-Math.min(1,Math.abs(offset)/height);
   const timing={duration:Math.round(160+135*remaining),easing:'cubic-bezier(.2,.72,.24,1)'};
   const slide=(node,from,to)=>node.animate([{transform:translate(from)},{transform:translate(to)}],timing);
   departing=previous;
   slide(v,dir*height+offset,0);
   slide(previous,offset,-dir*height).onfinish=()=>{
    if(departing===previous){release(previous);departing=null}
   };
   player.querySelector('.byline').animate([{opacity:.25},{opacity:1}],timing);
  }else release(previous);
  offset=0;
  return v;
 }
 const fmt=t=>Math.floor((t||0)/60)+':'+String(Math.floor((t||0)%60)).padStart(2,'0');
 const abort=new AbortController();
 const watch=new MutationObserver(()=>update());
 let afterClose;
 function exit(action){afterClose=action;host.close()}
 host.onclose=()=>{
  if(panel.open)panel.close();
  if(thread.open)thread.close();
  restoreThread();
  clearPreviews();departing=null;abort.abort();clearTimeout(tap);clearTimeout(delay);watch.disconnect();
  root.querySelectorAll('video').forEach(v=>{v.pause();v.removeAttribute('src');v.load()});
  host.remove();
  if(afterClose)afterClose()
 };
 $('exit').onclick=()=>exit();
 const returnToPost=action=>{
  const target=c;
  exit(()=>{
   if(!target?.article.isConnected)return;
   target.article.scrollIntoView({block:'center'});
   action?.(target);
  });
 };
 $('showPost').onclick=()=>returnToPost();
 // Keep the existing comment controls in the light DOM so replies, media,
 // editing and moderation use exactly the same handlers as the post.
 const thread=el('dialog','clipThread');
 thread.setAttribute('aria-labelledby','clipThreadTitle');
 thread.innerHTML=`<div class="clipThreadHead">
  <h2 id="clipThreadTitle">Comments <span></span></h2>
  <button type="button" aria-label="Close comments" autofocus>${svg('close')}</button>
 </div>`;
 const threadHead=thread.firstElementChild,threadCount=threadHead.querySelector('span');
 host.append(thread);
 let restoreComments=null;
 function restoreThread(){
  if(!restoreComments)return;
  restoreComments();restoreComments=null;
  shell.classList.remove('discussing');
  $('comment').setAttribute('aria-expanded','false');
  if(host.open)$('comment').focus({preventScroll:true});
 }
 function fitThread(){
  const viewport=window.visualViewport;
  if(!thread.open||!viewport)return;
  host.style.setProperty('--visible-height',viewport.height+'px');
  host.style.setProperty('--visible-top',viewport.offsetTop+'px');
 }
 window.visualViewport?.addEventListener('resize',fitThread,{signal:abort.signal});
 window.visualViewport?.addEventListener('scroll',fitThread,{signal:abort.signal});
 $('comment').onclick=()=>{
  if(!c||restoreComments||panel.open)return;
  if(!c.mountComments)return notify('Refresh BaaiChat to open comments.');
  clearTimeout(tap);tap=null;
  threadCount.textContent=c.p.comments;
  restoreComments=c.mountComments(thread);
  shell.classList.add('discussing');
  $('comment').setAttribute('aria-expanded','true');
  thread.showModal();
  fitThread();
 };
 thread.onclose=restoreThread;
 threadHead.querySelector('button').onclick=()=>thread.close();
 thread.onclick=e=>{
  if(e.target!==thread)return;
  const box=thread.getBoundingClientRect();
  if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)thread.close();
 };
 // Swiping down on the sheet header dismisses it. Scrolling the list never skips a clip.
 let dragStart=null;
 threadHead.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||e.target.closest('button'))return;
  dragStart=e.clientY;threadHead.setPointerCapture(e.pointerId);
 };
 threadHead.onpointercancel=()=>{dragStart=null};
 threadHead.onpointerup=e=>{
  if(dragStart!==null&&e.clientY-dragStart>55)thread.close();
  dragStart=null;
 };
 $('create').onclick=()=>exit(create);
 $('share').onclick=()=>c.share.click();
 host.showModal();
 document.querySelectorAll('.clipVideo').forEach(v=>v.pause());
 function notify(s){$('notice').textContent=s;clearTimeout(delay);delay=setTimeout(()=>$('notice').textContent='',1800)}
function showState(){
 const p=vid.paused;
 icon('play',p?'play':'pause',p?'Play':'Pause');
 $('paused').hidden=!p||panel.open;
 if(p)$('buffering').hidden=true;
 icon('sound',vid.muted?'muted':'sound',vid.muted?'Unmute':'Mute');
}
function play(){
 if(!host.open||!c||document.hidden||panel.open)return;
 vid.play().catch(err=>{if(err.name!=='AbortError')showState()});
}
function toggle(){if(vid.paused)play();else vid.pause()}
function syncTime(){
 const dur=Number.isFinite(vid.duration)?vid.duration:c?.p.clip_seconds||0;
 const p=dur?Math.min(1,vid.currentTime/dur):0;
 seek.value=Math.round(p*1000);seek.style.setProperty('--fill',p*100+'%');
 $('timer').textContent=fmt(vid.currentTime)+' / '+fmt(Math.round(dur));
 seek.setAttribute('aria-valuetext', $('timer').textContent)
}

 function icon(id,k,label){const b=$(id);b.innerHTML=svg(k);b.ariaLabel=label;b.title=label}
seek.oninput=()=>{if(Number.isFinite(vid.duration)){vid.currentTime=vid.duration*seek.value/1000;syncTime()}};
$('play').onclick=toggle;
$('sound').onclick=()=>{muted=!vid.muted;vid.muted=muted;showState()};
function focusMode(){
 const on=shell.classList.toggle('cinema');
 icon('focus',on?'collapse':'expand',on?'Exit focus mode':'Focus mode');
}
$('focus').onclick=focusMode;

 function neighbor(id,x){
  const side=$(id);

  side.replaceChildren();side.hidden=!x;
  if(!x)return;
  side.ariaLabel=(id==='next'?'Next':'Previous')+' clip by '+x.p.username;
  const wide=matchMedia('(min-width:701px)').matches;
  if(!navigator.connection?.saveData&&!previews.has(x)){
   const thumb=el('video',wide?'still':'queued');
   thumb.setAttribute('aria-hidden','true');thumb.playsInline=true;thumb.muted=true;thumb.preload='metadata';
   thumb.onloadedmetadata=()=>thumb.classList.toggle('portrait',thumb.videoHeight>thumb.videoWidth*1.35);
   thumb.src=x.video.src;
   thumb.dataset.side=id==='next'?'1':'-1';
   if(wide)side.append(thumb);
   else{thumb.style.transform='translateY('+(id==='next'?100:-100)+'%)';player.prepend(thumb)}
   previews.set(x,thumb);
  }
  const hit=el('span','sideGo');hit.innerHTML=svg(id);
  const time=el('span','sideTime');time.textContent=fmt(x.p.clip_seconds);
  const title=el('span','sideTitle');title.append(el('b','',x.p.body||'B-Clip'),el('small','','@'+x.p.username));
  side.append(hit,time,title)
 }
 function update(){
  if(!c)return;
  const p=c.p;
  $('share').ariaLabel=c.share.textContent==='Copied'?'Copied':'Share';
  $('share').querySelector('span').textContent=c.share.textContent;
  $('like').setAttribute('aria-pressed',!!p.liked);$('like').ariaLabel=p.liked?'Unlike':'Like';
  $('count').textContent=p.likes;$('ncomments').textContent=p.comments;
  if(thread.open)threadCount.textContent=p.comments;
  $('save').setAttribute('aria-pressed',!!p.saved);$('saveLabel').textContent=p.saved?'Saved':'Save';$('save').ariaLabel=p.saved?'Unsave':'Save';
  $('follow').hidden=!c.follow;
  if(c.follow){$('follow').textContent=c.follow.textContent;$('follow').setAttribute('aria-pressed',!!p.followed)}
 }
 async function act(key){
  const target=c,control=target?.[key];if(!control||control.disabled||$(key).disabled)return;
  const b=$(key);b.disabled=true;
  try{await control.onclick()}finally{b.disabled=false}
  if(!host.open||target!==c)return;
  update();
  if(document.getElementById('status').textContent)notify(document.getElementById('status').textContent.slice(0,60));
  if(!thread.open&&((key==='save'&&tab==='saved'&&!target.p.saved)||(key==='follow'&&tab==='following'&&!target.p.followed)))view(tab)
 }
 for(const k of ['save','follow','like'])$(k).onclick=()=>act(k);
 function render(index,dir=0){
  clearTimeout(tap);tap=null;vid.pause();watch.disconnect();leaveClip=null;
  $('notice').textContent='';$('strip').replaceChildren();
  const n=items.length;$('stage').hidden=!n;$('empty').hidden=!!n;
  if(!n){
   clearPreviews();offset=0;shell.classList.remove('cinema');
   c=null;vid.removeAttribute('src');vid.load();
   $('emptyTitle').textContent='No matches here';
   $('emptyNote').textContent=tab==='all'?'Return to the feed to load more or undo a hidden clip.':'Try another filter or load more clips.';
   $('back').textContent=tab==='all'?'Back to feed':label;
   return
  }
  pos=(index+n)%n;c=items[pos];
  const p=c.p,v=swapVideo(c,dir);
  neighbor('prev',n>2?items[(pos-1+n)%n]:null);
  neighbor('next',n>1?items[(pos+1)%n]:null);
  $('place').textContent='B-Clips · '+(pos+1)+' / '+n;
  $('pic').href='/feed?profile='+encodeURIComponent(p.username);
  $('pic').setAttribute('aria-label','View @'+p.username+'’s profile');
  $('pic').replaceChildren(...Array.from(c.article.querySelector('.postTop .avatar')?.children||[],x=>x.cloneNode(true)));
  $('name').textContent='@'+p.username;$('caption').textContent=p.body||'';
  update();
  watch.observe(c.article,{attributes:true,subtree:true,childList:true});
  v.onloadedmetadata=()=>{v.classList.toggle('portrait',v.videoHeight>v.videoWidth*1.35);syncTime()};
  if(v.readyState>=1)v.onloadedmetadata();
  v.onwaiting=()=>{$('buffering').hidden=v.paused};
  v.onplaying=()=>{$('buffering').hidden=true};
  v.onerror=()=>{if(v===vid&&host.open){$('buffering').hidden=true;notify('Playback unavailable')}};
  v.onplay=v.onpause=v.onvolumechange=showState;v.ontimeupdate=syncTime;
  if(personalized&&tab==='all')leaveClip=order.observe(v,p,()=>v===vid&&host.open&&!panel.open&&!thread.open);
  gestures(v);showState();syncTime();
  if(n>1)items.forEach((item,i)=>{
   if(Math.abs(i-pos)>4&&n>9)return;
   const b=el('button','');b.ariaLabel='Play clip '+(i+1);b.setAttribute('aria-current',i===pos);b.onclick=()=>render(i,Math.sign(i-pos));$('strip').append(b)
  });
  if(auto)play();
  if(tab==='all'&&n-pos<=4&&order?.hasMore?.()){
   // Start fetching before the last swipe, once the initial feed request is done.
   requestAnimationFrame(()=>{if(host.open&&tab==='all'&&c?.p===p)void moreClips()});
  }
 }
 function view(k,selected){
  tab=k;items=cards.filter(x=>x.article.isConnected&&(k==='all'||(k==='following'?x.p.followed:x.p.saved)));
  if(personalized&&k==='all'){
   const rest=order.rank(items.filter(x=>x!==selected),selected?.p.username);
   items=selected?[selected,...rest]:rest;
  }
  root.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.tab===k));
  render(Math.max(0,items.indexOf(selected)))
 }
 root.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>view(b.dataset.tab));
 $('back').onclick=()=>tab==='all'?exit():view('all');
 function moreClips(){
  if(pageRequest)return pageRequest;
  if(!order?.hasMore?.())return Promise.resolve();
  pageRequest=order.more().then(extra=>{
   if(!host.open||!extra.length)return;
   cards.push(...extra);
   if(tab==='all')items.push(...extra);
  }).finally(()=>{pageRequest=null});
  return pageRequest;
 }
 // At most one optional, first-party Shop preview per player visit.
 let forwardMoves=0;
 async function offerPreview(){
  const current=c;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),900);
  loading=true;
  try{
   const res=await fetch('/api/social',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({action:'featured_item'}),signal:controller.signal,cache:'no-store'});
   if(!res.ok)return;
   const {item}=await res.json();
   if(!item||!host.open||current!==c||panel.open||thread.open||document.hidden)return;
   const promo=el('dialog','shopPreview');
   promo.setAttribute('aria-label','Featured Shop item');
   const label=el('small',''),title=el('h2',''),link=el('a',''),skip=el('button','');
   label.textContent='Featured · Shop · @'+item.username;
   title.textContent=item.title;
   link.textContent='View item · $'+(item.price_cents/100).toFixed(2)+' USD';
   link.href='/feed?post='+encodeURIComponent(item.id);
   skip.textContent='Continue to next clip';
   skip.onclick=()=>promo.close();
   promo.append(label,title,link,skip);
   root.append(promo);
   vid.pause();springBack();
   await new Promise(resolve=>{
    promo.onclose=resolve;
    host.addEventListener('close',resolve,{once:true});
    promo.showModal();skip.focus();
   });
   promo.remove();
  }catch{/* Unavailable promotions must never block playback. */}
  finally{clearTimeout(timer);loading=false;}
 }
 // Only reorder upcoming clips. Once a clip is visible in a swipe, keep it as the destination.
 async function move(d){
  if(loading||panel.open||thread.open||!c){springBack();return}
  if(d>0&&tab==='all'&&order){
   const current=c;
   if(pos===items.length-1&&order.hasMore?.()){
    loading=true;
    try{await moreClips()}finally{loading=false}
    if(!host.open||tab!=='all'||current!==c||thread.open||panel.open){springBack();return}
   }
   if(items.length<2){springBack();return}
   if(++forwardMoves===5){
    await offerPreview();
    if(!host.open||current!==c||tab!=='all'||thread.open||panel.open)return;
   }
   leaveClip?.();
   if(personalized){
    const next=pos+1;
    if(next===items.length){
     const first=items[0];
     const rest=order.rank(items.slice(1,pos),first.p.username);
     items=[first,...rest,c].filter(x=>!order.hidden(x.p));
     return render(0,1);
    }
    const head=items.slice(0,next+1);
    items=[...head,...order.rank(items.slice(next+1),head.at(-1).p.username)];
   }
  }
  if(items.length>1)render(pos+d,d);else springBack()
 }
 function dismiss(){
  const old=c;
  resume=false;panel.close();old.hide(true);
  const before=items.slice(0,pos);
  const upcoming=order.rank(items.slice(pos+1),before.at(-1)?.p.username);
  items=[...before,...upcoming];
  render(upcoming.length?before.length:0,1);
  if(!items.length)return;
  notify('Hidden from For You');
 }
 $('prev').onclick=()=>move(-1);$('next').onclick=()=>move(1);
 function gestures(vid){
function love(){
 if(!c.p.liked)$('like').click();
 if(reduce){return}
 $('burst').animate([{opacity:0,transform:'translate(-50%,-50%) scale(.2)'},{opacity:1,transform:'translate(-50%,-50%) scale(1.1) rotate(-9deg)',offset:.38},{opacity:0,transform:'translate(-50%,-90%) scale(.9)'}],{duration:680,easing:'ease-out'})
}
 let origin=null;
 vid.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0||loading)return;
  origin={x:e.clientX,y:e.clientY,time:e.timeStamp,height:player.clientHeight};
  vid.setPointerCapture(e.pointerId);
 };
 vid.onpointermove=e=>{
  if(!origin||!e.isPrimary||reduce||items.length<2)return;
  const y=e.clientY-origin.y;
  if(!offset&&(Math.abs(y)<7||Math.abs(y)<=Math.abs(e.clientX-origin.x)))return;
  clearTimeout(tap);tap=null;
  const h=origin.height;
  offset=Math.max(-h,Math.min(h,y));
  vid.style.transform=translate(offset);
  for(const node of previews.values()){
   if(node.parentNode!==player)continue;
   if(items.length===2)node.dataset.side=offset>0?'-1':'1';
   const side=Number(node.dataset.side);
   node.style.transform=translate(offset+side*h);
  }
 };
 vid.onpointercancel=()=>{origin=null;springBack()};
 vid.onpointerup=e=>{
  if(!origin||!e.isPrimary)return;
  const dy=origin.y-e.clientY,dx=origin.x-e.clientX;
  const speed=Math.abs(dy)/Math.max(1,e.timeStamp-origin.time);
  const enough=Math.abs(dy)>=Math.min(90,origin.height*.14)||Math.abs(dy)>=30&&speed>.32;
  origin=null;
  if(enough&&Math.abs(dy)>Math.abs(dx)){clearTimeout(tap);tap=null;void move(Math.sign(dy));return}
  springBack();
  if(Math.abs(dy)+Math.abs(dx)>18)return;
  if(tap){clearTimeout(tap);tap=null;love()}else tap=setTimeout(()=>{tap=null;toggle()},270);
 };
 }
 function springBack(){
  if(!offset)return;
  const h=player.clientHeight;
  function returnTo(node,to){
   const from=node.style.transform;
   node.style.transform=to;
   node.animate([{transform:from},{transform:to}],{duration:180,easing:'ease-out'});
  }
  returnTo(vid,translate(0));
  for(const node of previews.values()){
   if(node.parentNode===player)returnTo(node,translate(Number(node.dataset.side)*h));
  }
  offset=0;
 }
 // Trackpads send many small deltas, followed by momentum. Consume one gesture per clip.
 let lastWheel=-Infinity,wheelDistance=0,consumed=false;
 $('stage').addEventListener('wheel',e=>{
  if(e.ctrlKey||panel.open||thread.open||Math.abs(e.deltaY)<=Math.abs(e.deltaX))return;
  const now=performance.now(),delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?player.clientHeight:1);
  if(now-lastWheel>150||Math.sign(delta)!==Math.sign(wheelDistance)&&Math.abs(delta)>8){
   consumed=false;wheelDistance=0;
  }
  lastWheel=now;
  if(consumed)return;
  wheelDistance+=delta;
  if(Math.abs(wheelDistance)>=36){consumed=true;void move(Math.sign(wheelDistance))}
 },{passive:true});
 host.addEventListener('keydown',e=>{
  if(loading||thread.open||panel.open||!c||root.activeElement===seek||e.altKey||e.ctrlKey||e.metaKey)return;
  if(['ArrowUp','ArrowLeft','ArrowRight','ArrowDown'].includes(e.key)){e.preventDefault();move(['ArrowUp','ArrowLeft'].includes(e.key)?-1:1)}
  if(e.key==='m')$('sound').click()
 });
 document.addEventListener('visibilitychange',()=>{if(document.hidden)vid.pause()},{signal:abort.signal});
 $('close').onclick=()=>panel.close();
 panel.onclose=()=>{showState();if(resume&&host.open)play()};
 function settings(){
  if(!panel.open){resume=!vid.paused;vid.pause();panel.showModal()}
  $('panelTitle').textContent='B-Clips';
  contents.replaceChildren();
  const row=(title,run)=>{const b=el('button','row',title);b.onclick=run;contents.append(b)};
  row('Playback speed · '+rate+'×',()=>{rate=rate===1?1.25:rate===1.25?1.5:rate===1.5 ? .75 : 1;vid.playbackRate=rate;settings()});
  row('Autoplay · '+(auto?'On':'Off'),()=>{auto=!auto;resume=auto;settings()});
  if(c){
   if(tab==='all'&&c.hide&&!order.hidden(c.p))row('Not interested',dismiss);
   row('View full post',()=>returnToPost());
   if(!c.p.mine)row('Report clip',()=>returnToPost(x=>x.article.querySelector('.reportAction')?.click()));
  }
  row('Return to feed',()=>exit());
  contents.append(el('small','',personalized?'For You uses likes, watch time and skips in this tab. Reset or switch to Latest in the B-Clips feed.':'Following and Saved filter the clips loaded on this page.'))
 }
 $('prefs').onclick=$('options').onclick=settings;
 view('all',selected)
}

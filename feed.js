'use strict';
const $=id=>document.getElementById(id);
let me=null,posts=[],busy=false,more=false;
const el=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=value;return n;};
const btn=(label,cls='action')=>{const b=el('button',cls,label);b.type='button';return b;};
const initial=name=>name.slice(0,2).toUpperCase();
const avatar=name=>el('div','avatar',initial(name));
const setStatus=t=>{$('status').textContent=t;};
const displayTime=t=>new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const privateLink=(name,label='Message')=>{const a=el('a','action messageLink',label);a.href='/messages?to='+encodeURIComponent(name);return a;};
async function request(path,action,extra={}){const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed.');return j;}
const api=(action,extra)=>request('/api/social',action,extra);
function signedIn(user){me=user;$('signedOut').hidden=!!me;$('workspace').hidden=!me;$('topUser').hidden=!me;if(!me)return;$('identity').textContent='@'+me.username;$('myName').textContent=me.username;$('myHandle').textContent='@'+me.username;$('myAvatar').textContent=$('composeAvatar').textContent=initial(me.username);void loadFeed();}
$('auth').onsubmit=async e=>{e.preventDefault();const button=e.submitter;if(!button)return;button.disabled=true;$('authStatus').textContent='';try{const r=await request('/api/account',button.value,{username:$('username').value,password:$('password').value});$('password').value='';signedIn(r.user);}catch(e){$('authStatus').textContent=e.message;}finally{button.disabled=false;}};
$('logout').onclick=async()=>{try{await request('/api/account','logout');location.reload();}catch(e){setStatus(e.message);}};
$('postBody').oninput=()=>{$('counter').textContent=$('postBody').value.length+'/1000';};
$('postForm').onsubmit=async e=>{e.preventDefault();const b=$('publish');if(b.disabled)return;b.disabled=true;setStatus('');try{await api('post',{body:$('postBody').value});$('postBody').value='';$('counter').textContent='0/1000';await loadFeed();}catch(e){setStatus(e.message);}finally{b.disabled=false;}};
$('peopleForm').onsubmit=async e=>{e.preventDefault();const box=$('peopleResult');box.textContent='Searching…';try{const {people}=await api('people',{username:$('findName').value.trim().replace(/^@/,'')});box.replaceChildren();if(!people.length){box.textContent='No matching user.';return;}for(const p of people){const row=el('div','person');row.append(avatar(p.username),el('strong','',p.username));if(!p.mine)row.append(privateLink(p.username));box.append(row);}}catch(e){box.textContent=e.message;}};
async function loadFeed(append=false){if(busy)return;busy=true;$('refresh').disabled=$('more').disabled=true;setStatus('');try{const r=await api('feed',append&&posts.length?{before:posts.at(-1).id}:{});posts=append?[...posts,...r.posts]:r.posts;more=r.more;if(append){for(const p of r.posts)$('posts').append(renderPost(p));}else render();$('more').hidden=!more;}catch(e){setStatus(e.message);}finally{busy=false;$('refresh').disabled=$('more').disabled=false;}}
$('refresh').onclick=()=>loadFeed();$('more').onclick=()=>loadFeed(true);
function render(){const box=$('posts');box.replaceChildren();if(!posts.length){box.append(el('div','card empty','No posts yet. Share the first update.'));return;}for(const p of posts)box.append(renderPost(p));}
function renderPost(p){
 const article=el('article','card post'),head=el('div','postTop'),meta=el('div','meta');
 meta.append(el('strong','',p.username),el('small','',displayTime(p.created_at)));head.append(avatar(p.username),meta);
 if(p.mine){const remove=btn('Delete','quiet');remove.onclick=async()=>{if(!confirm('Delete this post and its replies?'))return;remove.disabled=true;try{await api('delete',{postId:p.id});posts=posts.filter(x=>x.id!==p.id);article.remove();if(!posts.length)render();}catch(e){setStatus(e.message);}finally{remove.disabled=false;}};head.append(remove);}
 const actions=el('div','postActions'),like=btn(''),heart=el('span','heart'),count=el('span'),comment=btn(''),panel=el('section','comments');panel.hidden=true;let likes=p.likes,liked=p.liked,commentCount=p.comments;
 const updateLike=()=>{heart.textContent=liked?'♥':'♡';count.textContent=likes+' '+(likes===1?'like':'likes');like.classList.toggle('liked',liked);like.setAttribute('aria-pressed',String(liked));};like.append(heart,count);updateLike();
 like.onclick=async()=>{if(like.disabled)return;like.disabled=true;try{const r=await api('like',{postId:p.id,active:!liked});liked=p.liked=r.liked;likes=p.likes=r.likes;updateLike();}catch(e){setStatus(e.message);}finally{like.disabled=false;}};
 const updateComments=()=>{comment.textContent='Comments · '+commentCount;};updateComments();comment.setAttribute('aria-expanded','false');
 const list=el('div'),form=el('form','commentForm'),input=el('input');input.placeholder='Write a comment…';input.setAttribute('aria-label','Write a comment');input.maxLength=500;input.required=true;const send=el('button','','Send');send.type='submit';form.append(input,send);panel.append(list,form);
 async function loadComments(){list.textContent='Loading…';try{const r=await api('comments',{postId:p.id});list.replaceChildren();if(!r.comments.length)list.append(el('p','empty-message','No comments yet.'));for(const c of r.comments){const row=el('div','comment'),main=el('div','commentMain');main.append(el('strong','',c.username),el('p','',c.body));row.append(avatar(c.username),main);if(c.mine){const del=btn('Delete','quiet');del.onclick=async()=>{if(!confirm('Delete your comment?'))return;del.disabled=true;try{await api('delete_comment',{postId:p.id,commentId:c.id});commentCount=p.comments=Math.max(0,commentCount-1);updateComments();await loadComments();}catch(e){setStatus(e.message);}finally{del.disabled=false;}};row.append(del);}else row.append(privateLink(c.username));list.append(row);}}catch(e){list.textContent=e.message;}}
 comment.onclick=()=>{panel.hidden=!panel.hidden;comment.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)void loadComments();};
 form.onsubmit=async e=>{e.preventDefault();if(send.disabled)return;send.disabled=true;try{await api('comment',{postId:p.id,body:input.value});input.value='';commentCount=p.comments=commentCount+1;updateComments();await loadComments();}catch(e){setStatus(e.message);}finally{send.disabled=false;}};
 actions.append(like,comment);if(!p.mine)actions.append(privateLink(p.username));article.append(head,el('p','postText',p.body),actions,panel);return article;
}
(async()=>{try{const r=await request('/api/account','me');signedIn(r.user);}catch(e){$('signedOut').hidden=false;$('authStatus').textContent=e.message;}})();

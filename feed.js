'use strict';
const $=id=>document.getElementById(id);
let me=null,posts=[],busy=false,more=false;
const params=new URLSearchParams(location.search);
const profileUser=params.get('profile');
const postId=params.get('post');
const mode=postId?'post':profileUser?'profile':['following','saved','moderation','clips','privacy'].includes(params.get('view'))?params.get('view'):'all';
const profileHref=name=>'/feed?profile='+encodeURIComponent(name);
let profile=null,notificationBusy=false,notificationTimer=null;
const el=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=value;return n;};
const btn=(label,cls='action')=>{const b=el('button',cls,label);b.type='button';return b;};
const initial=name=>name.slice(0,2).toUpperCase();
function renderAvatar(box,name,version,source){
 box.replaceChildren(el('span','avatarInitial',initial(name)));
 if(version||source){const photo=el('img','avatarPhoto');photo.alt='';photo.decoding='async';photo.src=source||'/avatar?u='+encodeURIComponent(name)+'&v='+encodeURIComponent(version);photo.onerror=()=>photo.remove();box.append(photo);}
}
const avatar=(name,version)=>{const a=el('div','avatar');a.classList.add('tone'+(Array.from(name).reduce((n,c)=>n+c.charCodeAt(0),0)%5));renderAvatar(a,name,version);return a;};
async function loadMyAvatar(){if(!me)return;try{const {profile:p}=await api('profile',{username:me.username});renderAvatar($('myAvatar'),me.username,p.avatar_version);renderAvatar($('composeAvatar'),me.username,p.avatar_version);$('myName').textContent=p.display_name;ownBadge(p.red_verified);}catch{}}
let avatarDraft=undefined,avatarPreviewUrl='',imageTask=0,imageBusy=false;
function resetPicture(){
 imageTask++;imageBusy=false;avatarDraft=undefined;if(avatarPreviewUrl)URL.revokeObjectURL(avatarPreviewUrl);avatarPreviewUrl='';$('picture').value='';$('pictureStatus').textContent='';$('saveProfile').disabled=false;
 if(profile){renderAvatar($('picturePreview'),profile.username,profile.avatar_version);$('removePicture').disabled=!profile.avatar_version;}
}
async function squarePhoto(file){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error('Choose a JPG, PNG or WebP image up to 10 MB.');
 const original=URL.createObjectURL(file);
 try{
  const image=new Image();image.src=original;await image.decode();
  const w=image.naturalWidth,h=image.naturalHeight;if(!w||!h||w*h>40000000)throw Error('Image dimensions are too large.');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=320;const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image processing unavailable.');
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,320,320);const edge=Math.min(w,h);ctx.drawImage(image,(w-edge)/2,(h-edge)/2,edge,edge,0,0,320,320);
  let blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84));if(!blob||blob.type!=='image/jpeg'||blob.size>120000)blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.65));
  if(!blob||blob.type!=='image/jpeg'||blob.size>120000)throw Error('Image could not be compressed. Choose another picture.');
  const data=new Uint8Array(await blob.arrayBuffer());let binary='';for(const byte of data)binary+=String.fromCharCode(byte);
  return {blob,encoded:btoa(binary)};
 }finally{URL.revokeObjectURL(original);}
}
$('picture').onchange=async()=>{const file=$('picture').files[0];if(!file)return;const task=++imageTask;imageBusy=true;$('saveProfile').disabled=true;$('pictureStatus').textContent='Preparing picture…';
 try{const result=await squarePhoto(file);if(task!==imageTask)return;if(avatarPreviewUrl)URL.revokeObjectURL(avatarPreviewUrl);avatarPreviewUrl=URL.createObjectURL(result.blob);avatarDraft=result.encoded;renderAvatar($('picturePreview'),profile.username,null,avatarPreviewUrl);$('removePicture').disabled=false;$('pictureStatus').textContent='Picture ready. Save changes to upload.';
 }catch(e){if(task===imageTask)$('pictureStatus').textContent=e.message||'Unable to open image.';}finally{if(task===imageTask){imageBusy=false;$('saveProfile').disabled=false;}}};
$('removePicture').onclick=()=>{imageTask++;imageBusy=false;if(avatarPreviewUrl)URL.revokeObjectURL(avatarPreviewUrl);avatarPreviewUrl='';avatarDraft=null;$('picture').value='';renderAvatar($('picturePreview'),profile.username,null);$('removePicture').disabled=true;$('saveProfile').disabled=false;$('pictureStatus').textContent='Picture will be removed when you save.';};

const profileLink=(name,label,cls='nameLink')=>{const a=el('a',cls,label??name);a.href=profileHref(name);return a;};
function redBadge(){
 const b=btn('✓','redBadge');b.setAttribute('aria-label','Red Verified');b.title='Red Verified';
 b.onclick=e=>{e.preventDefault();e.stopPropagation();let dialog=$('redBadgeDialog');if(!dialog){dialog=el('dialog','badgeDialog');dialog.id='redBadgeDialog';const icon=el('div','badgeDialogIcon','✓');const close=btn('Close','secondary');close.onclick=()=>dialog.close();dialog.append(icon,el('h2','','Red Verified'),el('p','','Official BaaiChat designation. Not for sale.'),close);document.body.append(dialog);}if(typeof dialog.showModal==='function')dialog.showModal();else alert('Red Verified — Official BaaiChat designation. Not for sale.');};
 return b;
}
function addBadge(node,verified){if(verified===true&&!node.querySelector('.redBadge'))node.append(redBadge());}
function ownBadge(verified){const link=$('myProfile');if(verified===true&&!link.parentElement.querySelector('.redBadge'))link.after(redBadge());}
const setStatus=t=>{$('status').textContent=t;};
const displayTime=t=>new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const privateLink=(name,label='Message')=>{const a=el('a','action messageLink',label);a.href='/messages?to='+encodeURIComponent(name);return a;};
async function request(path,action,extra={}){const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed.');return j;}
const api=(action,extra)=>request('/api/social',action,extra);
const storyApi=(action,extra)=>request('/api/stories',action,extra);
const privacyApi=(action,extra)=>request('/api/privacy',action,extra);
function notificationBadge(total){
 for(const id of ['bellCount','sideCount']){const n=$(id);n.hidden=total===0;n.textContent=total>99?'99+':String(total);}
 $('notificationBell').setAttribute('aria-label',total?'Notifications, '+total+' unread':'Notifications');
 $('sidebarNotifications').setAttribute('aria-label',total?'Notifications, '+total+' unread':'Notifications');
}
function renderNotifications(r){
 $('notificationMessages').hidden=!r.messages;
 $('unreadMessageText').textContent=r.messages+' unread message'+(r.messages===1?'':'s');
 $('markNotifications').disabled=!r.unread;
 const list=$('notificationList');list.replaceChildren();
 if(!r.items.length){list.append(el('div','notificationEmpty','No social notifications yet.'));return;}
 for(const item of r.items){
  const row=el('a','notificationRow'+(item.read_at?'':' isUnread'));row.href=item.kind==='follow'?profileHref(item.username):'/feed?post='+encodeURIComponent(item.post_id);
  const description=el('div','notificationDescription'),name=el('strong','',item.display_name||item.username);
  const action=item.kind==='like'?' liked your post.':item.kind==='comment'?' commented on your post.':' followed you.';
  description.append(name,document.createTextNode(action),el('small','',displayTime(item.created_at)));
  row.append(avatar(item.username,item.avatar_version),description);
  if(!item.read_at){const dot=el('span','notificationDot');dot.setAttribute('aria-label','Unread');row.append(dot);}
  row.onclick=async e=>{if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||item.read_at)return;e.preventDefault();try{await api('notification_read',{id:item.id});}catch{}location.href=row.href;};
  list.append(row);
 }
}
async function refreshNotifications(force=false){
 if(!me||notificationBusy||document.hidden&&!force)return;
 notificationBusy=true;const open=$('notificationsDialog').open;
 try{const r=await api('notifications',{list:open});notificationBadge(Number(r.unread)+Number(r.messages));if(open&&$('notificationsDialog').open)renderNotifications(r);$('notificationStatus').textContent='';}
 catch(e){if(open)$('notificationStatus').textContent=e.message;}finally{notificationBusy=false;if(!open&&$('notificationsDialog').open)void refreshNotifications(true);}
}
function openNotifications(){const dialog=$('notificationsDialog');if(!dialog.open){$('notificationStatus').textContent='Loading…';dialog.showModal();}void refreshNotifications(true);}
$('notificationBell').onclick=$('sidebarNotifications').onclick=openNotifications;
$('closeNotifications').onclick=()=>$('notificationsDialog').close();
$('markNotifications').onclick=async()=>{const button=$('markNotifications');button.disabled=true;try{await api('notification_read',{all:true});void refreshNotifications(true);}catch(e){$('notificationStatus').textContent=e.message;button.disabled=false;}};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshNotifications();});

let reportPost=null,reportBusy=false,modTab='posts',modData=null,modBusy=false,actionDraft=null,actionBusy=false;
function openReport(id){reportPost=id;$('reportReason').value='';$('reportStatus').textContent='';$('reportDialog').showModal();}
$('cancelReport').onclick=()=>{if(!reportBusy)$('reportDialog').close();};
$('reportForm').onsubmit=async e=>{e.preventDefault();if(reportBusy||!reportPost)return;reportBusy=true;const button=e.submitter;if(button)button.disabled=true;try{const r=await api('report',{postId:reportPost,reason:$('reportReason').value});$('reportStatus').textContent=r.submitted?'Report submitted. Thank you.':'Report already submitted or post unavailable.';setTimeout(()=>{if($('reportDialog').open)$('reportDialog').close();},1200);}catch(e){$('reportStatus').textContent=e.message;}finally{reportBusy=false;if(button)button.disabled=false;}};
async function loadModeration(){
 if(modBusy||!me?.is_moderator||!me.red_verified)return;modBusy=true;$('refresh').disabled=true;$('modStatus').textContent='Loading…';
 try{const filters={username:$('modUsername').value.trim().replace(/^@/,''),reported:$('modReported').checked};const [base,story]=await Promise.all([api('mod_list',filters),storyApi('mod_list',filters)]);modData={...base,stories:story.stories,audit:[...base.audit,...story.audit.map(x=>({...x,action:x.action+'_story'}))].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))};$('modStatus').textContent='';showModeration();}catch(e){$('modStatus').textContent=e.message;}finally{modBusy=false;$('refresh').disabled=false;}
}
$('modSearch').onsubmit=e=>{e.preventDefault();void loadModeration();};$('modReported').onchange=()=>loadModeration();
for(const button of document.querySelectorAll('[data-modtab]'))button.onclick=()=>{modTab=button.dataset.modtab;for(const b of document.querySelectorAll('[data-modtab]'))b.setAttribute('aria-pressed',String(b===button));showModeration();};
function modButton(label,action,target,detail){const b=btn(label,action==='mod_remove'||action==='mod_suspend'?'modDanger':'secondary');b.onclick=()=>{actionDraft={action,...target};$('modActionTitle').textContent=label;$('modActionDetail').textContent=detail;$('modReason').value='';$('modActionStatus').textContent='';$('modActionDialog').showModal();};return b;}
function showModeration(){
 const box=$('modResults');box.replaceChildren();if(!modData)return;
 if(modTab==='posts'){
  if(!modData.posts.length){box.append(el('div','empty','No matching posts.'));return;}
  for(const p of modData.posts){
   const row=el('article','modItem'),head=el('div','modItemHead');head.append(profileLink(p.username),el('small','',p.removed_at?'Removed':'Visible'));row.append(head,el('p','modPostText',p.body||'Photo post'));
   if(p.has_clip){const a=el('a','modPhotoLink','Watch clip');a.href='/clip-video?id='+encodeURIComponent(p.id);a.target='_blank';a.rel='noopener';row.append(a);}
   if(p.has_photo){const a=el('a','modPhotoLink','View photo');a.href='/post-photo?id='+encodeURIComponent(p.id);a.target='_blank';a.rel='noopener';row.append(a);}
   if(p.reports)row.append(el('p','modReportCount',p.reports+' report(s): '+p.reasons.join(', ')));
   const buttons=el('div','modItemActions');if(p.red_verified||p.is_moderator)buttons.append(el('span','modProtected','Protected verification'));else buttons.append(modButton(p.removed_at?'Restore post':'Remove post',p.removed_at?'mod_restore':'mod_remove',{postId:p.id},p.removed_at?'Restore this post to the social feed.':'Hide this post from other users. The author sees a neutral removal notice.'));
   if(p.reports)buttons.append(modButton('Dismiss reports','mod_dismiss',{postId:p.id},'Close pending reports on this post without removing it.'));
   row.append(buttons);box.append(row);
  }
 }else if(modTab==='stories'){
  if(!modData.stories.length){box.append(el('div','empty','No active stories match.'));return;}
  for(const p of modData.stories){const row=el('article','modItem'),head=el('div','modItemHead');head.append(profileLink(p.username),el('small','',p.removed_at?'Removed':'Visible'));row.append(head,el('p','modPostText',p.caption||'Story'));
   const a=el('a','modPhotoLink','Review story');a.href='/story-media?id='+encodeURIComponent(p.id);a.target='_blank';a.rel='noopener';row.append(a);
   if(p.reports)row.append(el('p','modReportCount',p.reports+' report(s): '+p.reasons.join(', ')));
   if(p.red_verified||p.is_moderator)row.append(el('span','modProtected','Protected verification'));else row.append(modButton(p.removed_at?'Restore story':'Remove story',p.removed_at?'mod_restore':'mod_remove',{storyId:p.id},p.removed_at?'Restore story until its original expiry.':'Hide this story from the community. The owner sees a neutral removal notice.'));
   box.append(row);
  }
 }else if(modTab==='accounts'){
  if(!modData.accounts.length){box.append(el('div','empty','No matching accounts.'));return;}
  for(const a of modData.accounts){const row=el('article','modItem'),head=el('div','modItemHead');head.append(el('strong','','@'+a.username),el('small','',a.suspended_at?'Suspended':'Active'));row.append(head);if(a.red_verified||a.is_moderator)row.append(el('span','modProtected','Protected verification'));else row.append(modButton(a.suspended_at?'Restore account':'Suspend account',a.suspended_at?'mod_unsuspend':'mod_suspend',{username:a.username},a.suspended_at?'Restore sign-in and public content for @'+a.username+'.':'Revoke sessions and hide public content for @'+a.username+'. This is reversible.'));box.append(row);}
 }else{
  if(!modData.audit.length){box.append(el('div','empty','No moderation actions yet.'));return;}
  for(const a of modData.audit){const row=el('article','modItem');row.append(el('strong','',a.action.replaceAll('_',' ')),el('p','',a.target_username?'@'+a.target_username:a.target_post?'Post '+a.target_post:'Platform action'),el('p','',a.reason),el('small','',displayTime(a.created_at)));box.append(row);}
 }
}
$('cancelModAction').onclick=()=>{if(!actionBusy)$('modActionDialog').close();};
$('modActionForm').onsubmit=async e=>{e.preventDefault();if(!actionDraft||actionBusy)return;actionBusy=true;$('confirmModAction').disabled=$('cancelModAction').disabled=true;try{const {action,...target}=actionDraft;if(target.storyId)await storyApi(action,{id:target.storyId,reason:$('modReason').value});else await api(action,{...target,reason:$('modReason').value});$('modActionDialog').close();await loadModeration();}catch(e){$('modActionStatus').textContent=e.message;}finally{actionBusy=false;$('confirmModAction').disabled=$('cancelModAction').disabled=false;}};
function signedIn(user){me=user;$('signedOut').hidden=!!me;$('workspace').hidden=!me;$('topUser').hidden=!me;if(!me)return;$('identity').textContent='@'+me.username;$('myName').textContent=me.username;ownBadge(me.red_verified);$('myHandle').textContent='@'+me.username;$('myAvatar').textContent=$('composeAvatar').textContent=initial(me.username);
 $('myProfile').href=$('myProfileButton').href=$('mobileProfile').href=profileHref(me.username);
 for(const link of document.querySelectorAll('[data-nav],[data-mobile]'))if((link.dataset.nav||link.dataset.mobile)===mode)link.setAttribute('aria-current','page');
 if(mode==='profile'&&profileUser===me.username){$('myProfileButton').setAttribute('aria-current','page');$('mobileProfile').setAttribute('aria-current','page');}
 $('feedTabs').hidden=mode==='profile'||mode==='post'||mode==='moderation'||mode==='clips'||mode==='privacy';
 for(const link of $('feedTabs').querySelectorAll('a'))if(link.dataset.view===mode)link.setAttribute('aria-current','page');
 $('composerCard').hidden=mode==='saved'||mode==='post'||mode==='moderation'||mode==='clips'||mode==='privacy'||mode==='profile'&&profileUser!==me.username;
 const moderator=me.is_moderator===true&&me.red_verified===true;$('adminNav').hidden=$('adminTop').hidden=!moderator;
 if(mode==='moderation'){$('pageTitle').textContent='Moderation';$('pageSubtitle').textContent='Review reports and manage platform safety.';$('modPanel').hidden=false;$('modControls').hidden=!moderator;$('posts').hidden=true;if(moderator)void loadModeration();else $('modStatus').textContent='Moderator access required.';}
 else if(mode==='privacy'){$('pageTitle').textContent='Privacy & safety';$('pageSubtitle').textContent='Manage who can see your content and contact you.';$('privacyPanel').hidden=false;$('posts').hidden=true;void loadPrivacy();}else if(mode==='clips'){document.body.classList.add('clipsMode');$('pageTitle').textContent='B-Clips';$('pageSubtitle').textContent='Short videos. Real moments.';$('clipTools').hidden=false;$('newPost').textContent='Create clip ＋';}else if(mode==='post'){$('pageTitle').textContent='Post';$('pageSubtitle').textContent='';}else if(mode==='profile'){$('pageTitle').textContent='Profile';$('pageSubtitle').textContent='';void loadProfile();}else if(mode==='saved'){$('pageTitle').textContent='Saved posts';$('pageSubtitle').textContent='Only you can see your saved list.';}else if(mode==='following'){$('pageTitle').textContent='Following';$('pageSubtitle').textContent='Updates from people you follow, plus your own.';}
 if(mode==='all'||mode==='following'){$('storyShelf').hidden=false;void loadStories();}if(mode!=='moderation'&&mode!=='privacy')void loadFeed();void loadMyAvatar();void refreshNotifications();clearInterval(notificationTimer);notificationTimer=setInterval(()=>{if(!document.hidden)void refreshNotifications();},12000);if(location.hash==='#compose')focusComposer();}
$('auth').onsubmit=async e=>{e.preventDefault();const button=e.submitter;if(!button)return;button.disabled=true;$('authStatus').textContent='';try{const r=await request('/api/account',button.value,{username:$('username').value,password:$('password').value});$('password').value='';signedIn(r.user);}catch(e){$('authStatus').textContent=e.message;}finally{button.disabled=false;}};
function focusComposer(){if(mode==='clips'){openClipUpload();return;}if($('composerCard').hidden){location.href='/feed#compose';return;}$('composerCard').scrollIntoView({block:'center',behavior:'smooth'});$('postBody').focus({preventScroll:true});}
$('newPost').onclick=$('mobilePost').onclick=focusComposer;
$('logout').onclick=async()=>{try{await request('/api/account','logout');location.reload();}catch(e){setStatus(e.message);}};
let postPhotoDraft=null,postPhotoUrl='',postPhotoTask=0,postPhotoBusy=false,publishing=false;
function clearPostPhoto(){
 postPhotoTask++;postPhotoBusy=false;postPhotoDraft=null;
 if(postPhotoUrl)URL.revokeObjectURL(postPhotoUrl);postPhotoUrl='';
 $('postPhotoImage').removeAttribute('src');$('postPhoto').value='';$('postPhotoAlt').value='';$('postPhotoPreview').hidden=true;$('postPhotoStatus').textContent='';
 $('publish').disabled=publishing;
}
async function preparePostPhoto(file){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10*1024*1024)throw Error('Choose a JPG, PNG or WebP image up to 10 MB.');
 const original=URL.createObjectURL(file);
 try{
  const image=new Image();image.src=original;await image.decode();
  const w=image.naturalWidth,h=image.naturalHeight;if(!w||!h||w*h>40000000)throw Error('Image dimensions are too large.');
  const canvas=document.createElement('canvas'),scale=Math.min(1,1280/Math.max(w,h));canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Image processing unavailable.');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  let blob;for(const quality of [.84,.7,.5,.3]){blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));if(blob?.type==='image/jpeg'&&blob.size<=350000)break;}
  if(!blob||blob.type!=='image/jpeg'||blob.size>350000)throw Error('Image could not be compressed. Choose a smaller picture.');
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
  return {blob,encoded:btoa(binary)};
 }finally{URL.revokeObjectURL(original);}
}
$('postPhoto').onchange=async()=>{const file=$('postPhoto').files[0];if(!file||publishing)return;const task=++postPhotoTask;postPhotoBusy=true;$('publish').disabled=true;$('postPhotoStatus').textContent='Preparing photo…';try{
 const result=await preparePostPhoto(file);if(task!==postPhotoTask)return;
 if(postPhotoUrl)URL.revokeObjectURL(postPhotoUrl);postPhotoUrl=URL.createObjectURL(result.blob);postPhotoDraft=result.encoded;$('postPhotoImage').src=postPhotoUrl;$('postPhotoPreview').hidden=false;$('postPhotoStatus').textContent='';
 }catch(e){if(task===postPhotoTask){$('postPhotoStatus').textContent=e.message||'Unable to open image.';$('postPhoto').value='';}}finally{if(task===postPhotoTask){postPhotoBusy=false;$('publish').disabled=publishing;}}};
$('removePostPhoto').onclick=()=>{if(!publishing)clearPostPhoto();};
$('postBody').oninput=()=>{$('counter').textContent=$('postBody').value.length+'/1000';};
$('postForm').onsubmit=async e=>{e.preventDefault();if(publishing||postPhotoBusy)return;const body=$('postBody').value.trim();if(!body&&!postPhotoDraft){$('postPhotoStatus').textContent='Write a message or add a photo.';return;}publishing=true;$('publish').disabled=$('postPhoto').disabled=$('removePostPhoto').disabled=true;setStatus('');$('postPhotoStatus').textContent=postPhotoDraft?'Uploading photo…':'';try{await api('post',{body,...(postPhotoDraft?{photo:postPhotoDraft,alt:$('postPhotoAlt').value}:{})});$('postBody').value='';$('counter').textContent='0/1000';clearPostPhoto();await loadFeed();if(mode==='profile')void loadProfile();}catch(e){$('postPhotoStatus').textContent=e.message;}finally{publishing=false;$('publish').disabled=$('postPhoto').disabled=$('removePostPhoto').disabled=false;}};
$('peopleForm').onsubmit=async e=>{e.preventDefault();const box=$('peopleResult');box.textContent='Searching…';try{const {people}=await api('people',{username:$('findName').value.trim().replace(/^@/,'')});box.replaceChildren();if(!people.length){box.textContent='No matching user.';return;}for(const p of people){const row=el('div','person');row.append(avatar(p.username,p.avatar_version),profileLink(p.username));addBadge(row,p.red_verified);if(!p.mine)row.append(privateLink(p.username));box.append(row);}}catch(e){box.textContent=e.message;}};
async function loadFeed(append=false){if(busy)return;busy=true;$('refresh').disabled=$('more').disabled=true;setStatus('');try{const r=await api('feed',{mode,...(mode==='profile'?{username:profileUser}:mode==='post'?{postId}:{}),...(append&&posts.length?{before:posts.at(-1).id}:{})});posts=append?[...posts,...r.posts]:r.posts;more=r.more;if(append){for(const p of r.posts)$('posts').append(renderPost(p));}else render();$('more').hidden=!more;}catch(e){setStatus(e.message);}finally{busy=false;$('refresh').disabled=$('more').disabled=false;}}
$('refresh').onclick=()=>{if(mode==='moderation')return loadModeration();if(mode==='privacy')return loadPrivacy();if(mode==='all'||mode==='following')void loadStories();return loadFeed();};$('more').onclick=()=>loadFeed(true);
function render(){const box=$('posts');clipObserver?.disconnect();box.replaceChildren();if(!posts.length){box.append(el('div','card empty',mode==='clips'?'No B-Clips yet. Create the first one.':mode==='saved'?'No saved posts yet.':mode==='following'?'Follow people to see their updates here.':mode==='profile'?'No posts yet.':mode==='post'?'This post is no longer available.':'No posts yet. Share the first update.'));return;}for(const p of posts)box.append(renderPost(p));}
function renderPost(p){
 const article=el('article','card post'+(p.has_clip?' clipPost':'')),head=el('div','postTop'),meta=el('div','meta');
 const nameRow=el('span','nameRow');nameRow.append(profileLink(p.username,p.display_name||p.username));addBadge(nameRow,p.red_verified);meta.append(nameRow,el('small','','@'+p.username+' · '+displayTime(p.created_at)));head.append(avatar(p.username,p.avatar_version),meta);
 if(p.mine){const remove=btn('Delete','quiet');remove.onclick=async()=>{if(!confirm('Delete this post and its replies?'))return;remove.disabled=true;try{await api('delete',{postId:p.id});posts=posts.filter(x=>x.id!==p.id);article.remove();if(!posts.length)render();if(mode==='profile')void loadProfile();}catch(e){setStatus(e.message);}finally{remove.disabled=false;}};head.append(remove);}
 if(p.removed){article.append(head,el('p','postText removedNotice','This content has been removed by BaaiChat moderation.'));return article;}
 const actions=el('div','postActions'),like=btn(''),heart=el('span','heart'),count=el('span'),comment=btn(''),panel=el('section','comments');panel.hidden=true;let likes=p.likes,liked=p.liked,commentCount=p.comments;
 const updateLike=()=>{heart.textContent=liked?'♥':'♡';count.textContent=String(likes);like.setAttribute('aria-label',(liked?'Unlike':'Like')+' post, '+likes+' likes');like.classList.toggle('liked',liked);like.setAttribute('aria-pressed',String(liked));};like.append(heart,count);updateLike();
 like.onclick=async()=>{if(like.disabled)return;like.disabled=true;try{const r=await api('like',{postId:p.id,active:!liked});liked=p.liked=r.liked;likes=p.likes=r.likes;updateLike();}catch(e){setStatus(e.message);}finally{like.disabled=false;}};
 const commentIcon=el('i','toolIcon commentIcon');commentIcon.setAttribute('aria-hidden','true');const commentNumber=el('span');comment.append(commentIcon,commentNumber);const updateComments=()=>{commentNumber.textContent=String(commentCount);comment.setAttribute('aria-label','Comments, '+commentCount);};updateComments();comment.setAttribute('aria-expanded','false');
 const list=el('div'),form=el('form','commentForm'),input=el('input');input.placeholder='Write a comment…';input.setAttribute('aria-label','Write a comment');input.maxLength=500;input.required=true;const send=el('button','','Send');send.type='submit';form.append(input,send);panel.append(list,form);
 async function loadComments(){list.textContent='Loading…';try{const r=await api('comments',{postId:p.id});list.replaceChildren();if(!r.comments.length)list.append(el('p','empty-message','No comments yet.'));for(const c of r.comments){const row=el('div','comment'),main=el('div','commentMain');const nameRow=el('span','nameRow');nameRow.append(profileLink(c.username));addBadge(nameRow,c.red_verified);main.append(nameRow,el('p','',c.body));row.append(avatar(c.username,c.avatar_version),main);if(c.mine){const del=btn('Delete','quiet');del.onclick=async()=>{if(!confirm('Delete your comment?'))return;del.disabled=true;try{await api('delete_comment',{postId:p.id,commentId:c.id});commentCount=p.comments=Math.max(0,commentCount-1);updateComments();await loadComments();}catch(e){setStatus(e.message);}finally{del.disabled=false;}};row.append(del);}else row.append(privateLink(c.username));list.append(row);}}catch(e){list.textContent=e.message;}}
 comment.onclick=()=>{panel.hidden=!panel.hidden;comment.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)void loadComments();};
 form.onsubmit=async e=>{e.preventDefault();if(send.disabled)return;send.disabled=true;try{await api('comment',{postId:p.id,body:input.value});input.value='';commentCount=p.comments=commentCount+1;updateComments();await loadComments();}catch(e){setStatus(e.message);}finally{send.disabled=false;}};
 const save=btn('');const saveIcon=el('i','toolIcon saveIcon');saveIcon.setAttribute('aria-hidden','true');save.append(saveIcon);const updateSave=()=>{save.setAttribute('aria-label',p.saved?'Remove from saved posts':'Save post');save.title=p.saved?'Remove from saved posts':'Save post';save.classList.toggle('saved',!!p.saved);save.setAttribute('aria-pressed',String(!!p.saved));};updateSave();
 save.onclick=async()=>{if(save.disabled)return;save.disabled=true;try{const r=await api('save',{postId:p.id,active:!p.saved});p.saved=r.saved;updateSave();if(mode==='saved'&&!p.saved){posts=posts.filter(x=>x.id!==p.id);article.remove();if(!posts.length)render();}}catch(e){setStatus(e.message);}finally{save.disabled=false;}};
 actions.append(comment,like,save);if(!p.mine){actions.append(privateLink(p.username));const report=btn('Report','action reportAction');report.onclick=()=>openReport(p.id);actions.append(report);}article.append(head);if(p.body)article.append(el('p','postText',p.body));if(p.has_photo){
 const link=el('a','postMedia');link.href='/post-photo?id='+encodeURIComponent(p.id);link.target='_blank';link.rel='noopener';link.setAttribute('aria-label','Open photo in full size');
 const image=el('img','postImage');image.src=link.href;image.alt=p.photo_alt||'Photo shared by @'+p.username;image.loading='lazy';image.decoding='async';image.onerror=()=>{link.replaceChildren(el('span','photoUnavailable','Photo unavailable'));link.removeAttribute('href');};link.append(image);article.append(link);
 }
 if(p.has_clip){
  const media=el('div','clipMedia'),video=el('video','clipVideo');video.controls=true;video.playsInline=true;video.preload='none';video.loop=mode==='clips';video.muted=mode==='clips';video.src='/clip-video?id='+encodeURIComponent(p.id);
  video.setAttribute('aria-label','B-Clip by @'+p.username);media.append(video);article.insertBefore(media,article.children[1]||null);
  video.addEventListener('play',()=>{for(const other of document.querySelectorAll('.clipVideo'))if(other!==video)other.pause();});
  video.addEventListener('error',()=>{if(!media.querySelector('.clipError'))media.append(el('div','clipError','Video unavailable or unsupported by this browser.'));});
  const tag=el('span','clipTag','B-CLIP · '+p.clip_seconds+'s');head.append(tag);
  const share=btn('Share','action');share.onclick=async()=>{const url=location.origin+'/feed?post='+encodeURIComponent(p.id);try{if(navigator.share){await navigator.share({title:'B-Clip by @'+p.username,url});}else{await navigator.clipboard.writeText(url);share.textContent='Copied';setTimeout(()=>{share.textContent='Share';},1800);}}catch(e){if(e.name!=='AbortError')window.prompt('Copy this link',url);}};actions.append(share);
  if(!p.mine){const follow=btn(p.followed?'Following':'Follow','clipFollow');follow.onclick=async()=>{follow.disabled=true;try{const active=!p.followed;const r=await api('follow',{username:p.username,active});for(const item of posts)if(item.username===p.username)item.followed=r.followed;p.followed=r.followed;for(const x of document.querySelectorAll('.clipFollow'))if(x.dataset.username===p.username)x.textContent=r.followed?'Following':r.requested?'Requested':'Follow';}catch(e){setStatus(e.message);}finally{follow.disabled=false;}};follow.dataset.username=p.username;head.append(follow);}
  if(mode==='clips')clipObserver?.observe(article);
 }
 article.append(actions,panel);return article;
}
async function loadProfile(){
 try{
  const result=await api('profile',{username:profileUser});profile=result.profile;
  $('profileCard').hidden=false;renderAvatar($('profileAvatar'),profile.username,profile.avatar_version);
  $('profileName').textContent=profile.display_name;addBadge($('profileName'),profile.red_verified);$('profileHandle').textContent='@'+profile.username;
  $('profileBio').textContent=profile.bio;
  const stats=$('profileStats');stats.replaceChildren();for(const [count,label] of [[profile.posts,'Posts'],[profile.followers,'Followers'],[profile.following,'Following']]){const n=el('span');n.append(el('strong','',count??'—'),document.createTextNode(label));stats.append(n);}
  const actions=$('profileActions');actions.replaceChildren();
  if(profile.mine){const settings=el('a','secondary profilePrivacyLink','Privacy & safety');settings.href='/feed?view=privacy';actions.append(settings);const edit=btn('Edit profile','secondary');edit.onclick=()=>{$('profileEdit').hidden=false;$('displayName').value=profile.display_name;$('bio').value=profile.bio;resetPicture();$('displayName').focus();};actions.append(edit);}else{
    const follow=btn(profile.followed?'Following':profile.requested?'Requested':profile.private_profile?'Request follow':'Follow',profile.followed||profile.requested?'secondary':'');follow.setAttribute('aria-pressed',String(profile.followed));
    follow.onclick=async()=>{follow.disabled=true;try{await api('follow',{username:profile.username,active:!profile.followed&&!profile.requested});await loadProfile();await loadFeed();}catch(e){setStatus(e.message);}finally{follow.disabled=false;}};
    const block=btn('Block','secondary');block.onclick=async()=>{if(!confirm('Block @'+profile.username+'? This removes both follow connections.'))return;block.disabled=true;try{await privacyApi('block',{username:profile.username});location.href='/feed?view=privacy';}catch(e){setStatus(e.message);block.disabled=false;}};actions.append(follow,privateLink(profile.username),block);if(profile.private_profile&&!profile.can_view){$('profileBio').textContent='Private account · Request to follow to see posts, clips and stories.';}
  }
 }catch(e){setStatus(e.message);}
}
$('cancelEdit').onclick=()=>{resetPicture();$('profileEdit').hidden=true;};
$('profileEdit').onsubmit=async e=>{e.preventDefault();const button=e.submitter;if(button?.disabled||imageBusy)return;if(button)button.disabled=true;$('picture').disabled=$('removePicture').disabled=$('cancelEdit').disabled=true;try{await api('edit_profile',{displayName:$('displayName').value,bio:$('bio').value,...(avatarDraft!==undefined?{avatar:avatarDraft}:{})});$('profileEdit').hidden=true;await loadProfile();resetPicture();await loadMyAvatar();await loadFeed();}catch(e){setStatus(e.message);}finally{if(button)button.disabled=false;$('picture').disabled=$('cancelEdit').disabled=false;$('removePicture').disabled=avatarDraft===null||avatarDraft===undefined&&!profile?.avatar_version;}};
// Only the visible clip plays. Native controls allow pause, sound, seeking and fullscreen.
const clipObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
 for(const entry of entries){const v=entry.target.querySelector('video');if(!v)continue;if(entry.isIntersecting&&entry.intersectionRatio>=.65&&!document.hidden){v.play().catch(()=>{});}else v.pause();}
},{threshold:[0,.65]}):null;
document.addEventListener('visibilitychange',()=>{if(document.hidden)for(const v of document.querySelectorAll('.clipVideo'))v.pause();});
let clipPreviewUrl='',clipReady=false,clipUploading=false,clipTask=0;
function resetClip(){
 clipTask++;clipReady=false;$('publishClip').disabled=true;$('clipFile').value='';$('clipCaption').value='';$('clipUploadStatus').textContent='';
 const v=$('clipPreview');v.pause();v.removeAttribute('src');v.load();v.hidden=true;if(clipPreviewUrl)URL.revokeObjectURL(clipPreviewUrl);clipPreviewUrl='';
}
function openClipUpload(){for(const v of document.querySelectorAll('.clipVideo'))v.pause();resetClip();$('clipUploadDialog').showModal();}
$('uploadClip').onclick=openClipUpload;$('cancelClip').onclick=()=>$('clipUploadDialog').close();
$('clipUploadDialog').addEventListener('cancel',e=>{if(clipUploading)e.preventDefault();});
$('clipUploadDialog').addEventListener('close',resetClip);
$('clipFile').onchange=()=>{
 const task=++clipTask,file=$('clipFile').files[0],v=$('clipPreview');clipReady=false;$('publishClip').disabled=true;v.pause();v.removeAttribute('src');v.hidden=true;
 if(clipPreviewUrl)URL.revokeObjectURL(clipPreviewUrl);clipPreviewUrl='';
 if(!file)return;
 if(file.size>6000000||!file.name.toLowerCase().endsWith('.mp4')){$('clipUploadStatus').textContent='Choose an MP4 file up to 6 MB.';return;}
 $('clipUploadStatus').textContent='Checking video…';clipPreviewUrl=URL.createObjectURL(file);
 v.onloadedmetadata=()=>{if(task!==clipTask)return;if(!Number.isFinite(v.duration)||v.duration<=0||v.duration>180||!v.videoWidth){$('clipUploadStatus').textContent='Choose a video no longer than 3 minutes.';return;}clipReady=true;v.hidden=false;$('publishClip').disabled=false;$('clipUploadStatus').textContent=Math.ceil(v.duration)+' seconds · '+(file.size/1000000).toFixed(2)+' MB';};
 v.onerror=()=>{if(task===clipTask){clipReady=false;$('publishClip').disabled=true;$('clipUploadStatus').textContent='This video cannot be played. Try a standard H.264 MP4.';}};
 v.src=clipPreviewUrl;v.load();
};
$('clipForm').onsubmit=async e=>{
 e.preventDefault();if(!clipReady||clipUploading)return;clipUploading=true;const file=$('clipFile').files[0];$('publishClip').disabled=$('cancelClip').disabled=$('clipFile').disabled=$('clipCaption').disabled=true;$('clipUploadStatus').textContent='Uploading video…';
 try{const r=await fetch('/api/clip-upload',{method:'POST',headers:{'Content-Type':'video/mp4','X-Clip-Caption':encodeURIComponent($('clipCaption').value.trim())},body:file});const j=await r.json();if(!r.ok)throw Error(j.error||'Upload failed');$('clipUploadDialog').close();await loadFeed();window.scrollTo({top:0,behavior:'smooth'});}
 catch(e){$('clipUploadStatus').textContent=e.message;}finally{clipUploading=false;$('publishClip').disabled=!clipReady;$('cancelClip').disabled=$('clipFile').disabled=$('clipCaption').disabled=false;}
};
// Stories: expiry-aware gallery and viewer; media never appears in the main post feed.
let storyRows=[],storyQueue=[],storyIndex=0,storyBusy=false,storyClock=0,storyElapsed=0,storyLast=0,storyPaused=false,storyLoaded=false,storySession=0;
const storyCurrent=()=>storyQueue[storyIndex];
const liveStory=s=>new Date(s.expires_at).getTime()>Date.now();
function renderStories(){
 const rail=$('storyTiles');rail.replaceChildren();let groups=new Map();
 for(const s of storyRows.filter(liveStory)){if(!groups.has(s.username))groups.set(s.username,[]);groups.get(s.username).push(s);}
 for(const rows of groups.values()){
  rows.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));const s=rows.at(-1),tile=btn('','storyTile'),ring=el('span','storyRing'+(rows.every(x=>x.seen||x.mine)?' seen':''));
  ring.append(avatar(s.username,s.avatar_version));const label=el('span','storyLabel',s.mine?'My stories':s.display_name);tile.append(ring,label);tile.title='View stories by '+s.username;
  if(s.red_verified){const badge=el('span','redBadge','✓');badge.title='Red Verified';badge.setAttribute('aria-label','Red Verified');label.append(badge);}
  tile.onclick=()=>openStory(rows);rail.append(tile);
 }
}
async function loadStories(){if(storyBusy||!me)return;storyBusy=true;try{const r=await storyApi('list');storyRows=r.stories;renderStories();$('storyShelfStatus').textContent='';}catch(e){$('storyShelfStatus').textContent=e.message;}finally{storyBusy=false;}}
$('refreshStories').onclick=loadStories;
setInterval(()=>{if(me&&!$('storyShelf').hidden&&!document.hidden)void loadStories();},60000);
function stopStoryMedia(){clearInterval(storyClock);storyClock=0;const v=$('storyStage').querySelector('video');if(v){v.pause();v.removeAttribute('src');v.load();}$('storyStage').replaceChildren();}
function closeStory(){if($('storyViewer').open)$('storyViewer').close();}
function openStory(rows){
 for(const v of document.querySelectorAll('.clipVideo'))v.pause();
 const ordered=storyRows.filter(x=>liveStory(x)&&x.username!==rows[0].username),groups=new Map();for(const x of ordered){if(!groups.has(x.username))groups.set(x.username,[]);groups.get(x.username).push(x);}
 storyQueue=[...rows,...[...groups.values()].flatMap(x=>x.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at)))];storyIndex=0;
 if(!$('storyViewer').open)$('storyViewer').showModal();showStory();
}
function moveStory(delta){storyIndex+=delta;if(storyIndex<0)storyIndex=0;if(storyIndex>=storyQueue.length){closeStory();return;}showStory();}
function toggleStoryPause(pause=!storyPaused){storyPaused=pause;$('storyPause').textContent=pause?'▶':'Ⅱ';$('storyPause').setAttribute('aria-label',pause?'Resume story':'Pause story');const v=$('storyStage').querySelector('video');if(v){if(pause)v.pause();else v.play().catch(()=>{});}storyLast=performance.now();}
function showStory(){
 stopStoryMedia();const session=++storySession,s=storyCurrent();if(!s){closeStory();return;}if(!liveStory(s)){moveStory(1);return;}
 storyPaused=false;storyElapsed=0;storyLast=performance.now();storyLoaded=false;$('storyPause').textContent='Ⅱ';$('storyPause').setAttribute('aria-label','Pause story');
 $('storyViewerStatus').textContent='';$('storyViewerList').hidden=true;$('storyViewerList').replaceChildren();$('storyText').textContent=s.caption;$('storyAge').textContent='Expires '+new Date(s.expires_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
 $('storyDelete').hidden=!s.mine;$('storyViewers').hidden=!s.mine||s.removed;$('storyViewers').textContent=(s.views??0)+' views';$('storyReport').hidden=s.mine||s.removed;$('storyPrev').disabled=storyIndex===0;
 const author=$('storyAuthor'),label=el('span','storyAuthorName',s.display_name);author.replaceChildren(avatar(s.username,s.avatar_version),label);if(s.red_verified){const badge=el('span','redBadge','✓');badge.title='Red Verified';label.append(badge);}
 const progress=$('storyProgress');progress.replaceChildren();const group=storyQueue.filter(x=>x.username===s.username),segmentIndex=group.findIndex(x=>x.id===s.id);let meter;
 for(let i=0;i<group.length;i++){const p=el('progress');p.max=1;p.value=i<segmentIndex?1:0;p.setAttribute('aria-label','Story '+(i+1)+' of '+group.length);progress.append(p);if(i===segmentIndex)meter=p;}
 function loaded(){if(session!==storySession||!$('storyViewer').open||storyLoaded)return;storyLoaded=true;storyLast=performance.now();if(!s.mine){s.seen=true;void storyApi('seen',{id:s.id}).catch(()=>{});}}
 function failed(){if(session===storySession){$('storyViewerStatus').textContent='Story unavailable. Choose the next story.';toggleStoryPause(true);}}
 if(s.removed){$('storyStage').append(el('p','storyNotice','This content has been removed by BaaiChat moderation.'));toggleStoryPause(true);}
 else if(s.kind==='image/jpeg'){const img=el('img');img.alt=s.caption||'Story photo by @'+s.username;img.onload=loaded;img.onerror=failed;img.src='/story-media?id='+encodeURIComponent(s.id);$('storyStage').append(img);}
 else{const v=el('video');v.playsInline=true;v.controls=true;v.muted=true;v.preload='metadata';v.onloadeddata=()=>{loaded();if(!storyPaused)v.play().catch(()=>{});};v.onerror=failed;v.onended=()=>{if(session===storySession)moveStory(1);};v.src='/story-media?id='+encodeURIComponent(s.id);$('storyStage').append(v);}
 storyClock=setInterval(()=>{if(session!==storySession||!$('storyViewer').open)return;if(!liveStory(s)){moveStory(1);return;}const now=performance.now(),delta=Math.min(250,now-storyLast);storyLast=now;if(document.hidden||storyPaused||!storyLoaded)return;const v=$('storyStage').querySelector('video');if(v){if(meter&&Number.isFinite(v.duration)&&v.duration>0)meter.value=Math.min(1,v.currentTime/v.duration);}else{storyElapsed+=delta;if(meter)meter.value=Math.min(1,storyElapsed/(s.seconds*1000));if(storyElapsed>=s.seconds*1000)moveStory(1);}},100);
}
$('storyViewer').addEventListener('close',()=>{storySession++;stopStoryMedia();void loadStories();});
$('closeStory').onclick=closeStory;$('storyPrev').onclick=()=>moveStory(-1);$('storyNext').onclick=()=>moveStory(1);$('storyPause').onclick=()=>toggleStoryPause();
$('storyViewer').addEventListener('keydown',e=>{if(e.target.tagName==='VIDEO')return;if(e.key==='ArrowRight'){e.preventDefault();moveStory(1);}if(e.key==='ArrowLeft'){e.preventDefault();moveStory(-1);}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&$('storyViewer').open)toggleStoryPause(true);});
let touchStart=null;$('storyStage').addEventListener('touchstart',e=>{touchStart=e.touches[0]?.clientX;},{passive:true});$('storyStage').addEventListener('touchend',e=>{const x=e.changedTouches[0]?.clientX;if(touchStart!==null&&Number.isFinite(x)&&Math.abs(x-touchStart)>70)moveStory(x<touchStart?1:-1);touchStart=null;},{passive:true});
$('storyViewers').onclick=async()=>{const s=storyCurrent();if(!s?.mine)return;toggleStoryPause(true);const box=$('storyViewerList');box.hidden=false;box.textContent='Loading…';try{const r=await storyApi('viewers',{id:s.id});if(storyCurrent()?.id!==s.id)return;box.replaceChildren(el('strong','','Viewers'));if(!r.viewers.length)box.append(el('p','','No views yet.'));for(const v of r.viewers)box.append(el('p','','@'+v.username));}catch(e){box.textContent=e.message;}};
$('storyDelete').onclick=async()=>{const s=storyCurrent();if(!s?.mine)return;toggleStoryPause(true);if(!confirm('Delete this story now?'))return;$('storyDelete').disabled=true;try{await storyApi('delete',{id:s.id});storyRows=storyRows.filter(x=>x.id!==s.id);storyQueue=storyQueue.filter(x=>x.id!==s.id);showStory();void loadStories();}catch(e){$('storyViewerStatus').textContent=e.message;}finally{$('storyDelete').disabled=false;}};
let reportStoryId=null,storyReporting=false;$('storyReport').onclick=()=>{const s=storyCurrent();if(!s||s.mine)return;toggleStoryPause(true);reportStoryId=s.id;$('storyReportReason').value='';$('storyReportStatus').textContent='';$('storyReportDialog').showModal();};
$('cancelStoryReport').onclick=()=>{if(!storyReporting)$('storyReportDialog').close();};
$('storyReportDialog').addEventListener('cancel',e=>{if(storyReporting)e.preventDefault();});
$('storyReportForm').onsubmit=async e=>{e.preventDefault();if(storyReporting||!reportStoryId)return;storyReporting=true;$('submitStoryReport').disabled=true;try{const r=await storyApi('report',{id:reportStoryId,reason:$('storyReportReason').value});$('storyReportDialog').close();$('storyViewerStatus').textContent=r.submitted?'Report submitted.':'Already reported or unavailable.';}catch(e){$('storyReportStatus').textContent=e.message;}finally{storyReporting=false;$('submitStoryReport').disabled=false;}};
let storyDraft=null,storyDraftUrl='',storyTask=0,storyUploading=false;
function clearStoryPreview(){storyTask++;storyDraft=null;$('publishStory').disabled=true;const v=$('storyPreviewVideo');v.pause();v.removeAttribute('src');v.load();v.hidden=true;$('storyPreviewPhoto').removeAttribute('src');$('storyPreviewPhoto').hidden=true;$('storyPreview').hidden=true;if(storyDraftUrl)URL.revokeObjectURL(storyDraftUrl);storyDraftUrl='';}
$('createStory').onclick=()=>{clearStoryPreview();$('storyFile').value='';$('storyCaption').value='';$('storyUploadStatus').textContent='';$('storyComposer').showModal();};
$('storyComposer').addEventListener('close',clearStoryPreview);$('storyComposer').addEventListener('cancel',e=>{if(storyUploading)e.preventDefault();});$('cancelStory').onclick=()=>{if(!storyUploading)$('storyComposer').close();};
$('storyFile').onchange=async()=>{clearStoryPreview();const task=storyTask,file=$('storyFile').files[0];if(!file)return;$('storyUploadStatus').textContent='Preparing media…';
 try{
 if(file.type.startsWith('image/')){const r=await preparePostPhoto(file);if(task!==storyTask)return;storyDraft=r.blob;storyDraftUrl=URL.createObjectURL(r.blob);$('storyPreviewPhoto').src=storyDraftUrl;$('storyPreviewPhoto').hidden=false;$('storyPreview').hidden=false;$('publishStory').disabled=false;$('storyUploadStatus').textContent='Photo ready.';}
 else{if(!file.name.toLowerCase().endsWith('.mp4')||file.size>3000000)throw Error('Choose an MP4 video up to 3 MB.');const v=$('storyPreviewVideo');storyDraftUrl=URL.createObjectURL(file);v.onloadedmetadata=()=>{if(task!==storyTask)return;if(!Number.isFinite(v.duration)||v.duration<=0||v.duration>30||!v.videoWidth){$('storyUploadStatus').textContent='Choose a video no longer than 30 seconds.';return;}storyDraft=file;v.hidden=false;$('storyPreview').hidden=false;$('publishStory').disabled=false;$('storyUploadStatus').textContent=Math.ceil(v.duration)+' seconds · Ready';};v.onerror=()=>{if(task===storyTask){storyDraft=null;$('publishStory').disabled=true;$('storyUploadStatus').textContent='Video not supported. Try a standard H.264 MP4.';}};v.src=storyDraftUrl;v.load();}
 }catch(e){if(task===storyTask)$('storyUploadStatus').textContent=e.message;}
};
$('storyForm').onsubmit=async e=>{e.preventDefault();if(storyUploading||!storyDraft)return;storyUploading=true;$('publishStory').disabled=$('cancelStory').disabled=$('storyFile').disabled=$('storyCaption').disabled=true;$('storyUploadStatus').textContent='Sharing story…';
 try{const r=await fetch('/api/story-upload',{method:'POST',headers:{'Content-Type':storyDraft.type==='image/jpeg'?'image/jpeg':'video/mp4','X-Clip-Caption':encodeURIComponent($('storyCaption').value.trim())},body:storyDraft});const j=await r.json();if(!r.ok)throw Error(j.error||'Upload failed');$('storyComposer').close();await loadStories();}
 catch(e){$('storyUploadStatus').textContent=e.message;}finally{storyUploading=false;$('publishStory').disabled=!storyDraft;$('cancelStory').disabled=$('storyFile').disabled=$('storyCaption').disabled=false;}
};
let privacyBusy=false;
function privacyRow(container,item,actions){
 const row=el('div','privacyRow');row.append(el('strong','','@'+item.username));
 for(const [label,action] of actions){const button=btn(label,label==='Approve'?'':'secondary');button.onclick=async()=>{if(action==='remove_follower'&&!confirm('Remove @'+item.username+' from your followers?'))return;button.disabled=true;try{await privacyApi(action,{username:item.username});await loadPrivacy();}catch(e){$('privacyStatus').textContent=e.message;}finally{button.disabled=false;}};row.append(button);}container.append(row);
}
async function loadPrivacy(){
 if(privacyBusy||!me)return;privacyBusy=true;$('refresh').disabled=true;$('savePrivacy').disabled=true;try{
 const r=await privacyApi('get');$('privateProfile').checked=r.settings.private_profile;$('dmPolicy').value=r.settings.dm_policy;$('callPolicy').value=r.settings.call_policy;
 const groups=[['followRequests',r.requests,[['Approve','approve'],['Decline','decline']],'No pending follow requests.'],['approvedFollowers',r.followers,[['Remove','remove_follower']],'No followers yet.'],['blockedUsers',r.blocks,[['Unblock','unblock']],'No blocked accounts.']];
 for(const [id,items,actions,empty] of groups){const box=$(id);box.replaceChildren();if(!items.length)box.append(el('p','privacyNote',empty));else for(const item of items)privacyRow(box,item,actions);}
 }catch(e){$('privacyStatus').textContent=e.message;}finally{privacyBusy=false;$('refresh').disabled=$('savePrivacy').disabled=false;}
}
$('privacyForm').onsubmit=async e=>{e.preventDefault();if(privacyBusy)return;$('savePrivacy').disabled=true;try{await privacyApi('save',{privateProfile:$('privateProfile').checked,dmPolicy:$('dmPolicy').value,callPolicy:$('callPolicy').value});$('privacyStatus').textContent='Privacy settings saved.';}catch(e){$('privacyStatus').textContent=e.message;}finally{$('savePrivacy').disabled=false;}};
$('blockForm').onsubmit=async e=>{e.preventDefault();const name=$('blockName').value.trim().replace(/^@/,'');if(!confirm('Block @'+name+'? This removes both follow connections.'))return;const b=e.submitter;b.disabled=true;try{await privacyApi('block',{username:name});$('blockName').value='';$('blockStatus').textContent='Account blocked.';await loadPrivacy();}catch(e){$('blockStatus').textContent=e.message;}finally{b.disabled=false;}};
(async()=>{try{const r=await request('/api/account','me');signedIn(r.user);}catch(e){$('signedOut').hidden=false;$('authStatus').textContent=e.message;}})();








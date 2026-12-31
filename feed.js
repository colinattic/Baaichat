'use strict';
const $=id=>document.getElementById(id);
let me=null,posts=[],busy=false,more=false;
const params=new URLSearchParams(location.search);
const profileUser=params.get('profile');
const postId=params.get('post');
const mode=postId?'post':profileUser?'profile':['latest','explore','following','saved','shop','moderation','clips','privacy','verification'].includes(params.get('view'))?params.get('view'):'all';
// A tab visit opens the player once. Refresh, pagination, and View post stay in the list.
const enterClips=mode==='clips'&&!['#compose','#real-time'].includes(location.hash);
if(enterClips){
 document.body.classList.add('openingClips');
 void import('/clips-player.js').catch(()=>{});
}
const clipHref=id=>'/feed?view=clips&clip='+encodeURIComponent(id);
const exploreQuery=(params.get('q')||'').trim().slice(0,80);
const exploreFilter=['popular','latest','clips'].includes(params.get('filter'))?params.get('filter'):exploreQuery?'latest':'popular';
const exploreHref=(q='',filter='popular')=>'/feed?'+new URLSearchParams({view:'explore',...(q?{q}:{}),filter});
const profileHref=name=>'/feed?profile='+encodeURIComponent(name);
let profile=null,notificationBusy=false,notificationTimer=null;
const el=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value!==undefined)n.textContent=value;return n;};
const btn=(label,cls='action')=>{const b=el('button',cls,label);b.type='button';return b;};
const initial=name=>name.slice(0,2).toUpperCase();
function renderAvatar(box,name,version,source){
 box.replaceChildren(el('span','avatarInitial',initial(name)));
 if(version||source){const photo=el('img','avatarPhoto');photo.alt='';photo.decoding='async';photo.src=source||'/avatar?u='+encodeURIComponent(name)+'&v='+encodeURIComponent(version);photo.onerror=()=>photo.remove();box.append(photo);}
}
function linkAvatar(node,name){
 node.href=profileHref(name);
 node.setAttribute('aria-label','View @'+name+'’s profile');
 return node;
}
const avatar=(name,version,linked=true)=>{const a=el(linked?'a':'span','avatar');if(linked)linkAvatar(a,name);a.classList.add('tone'+(Array.from(name).reduce((n,c)=>n+c.charCodeAt(0),0)%5));renderAvatar(a,name,version);return a;};
async function loadMyAvatar(){if(!me)return;try{const {profile:p}=await api('profile',{username:me.username});renderAvatar($('myAvatar'),me.username,p.avatar_version);renderAvatar($('headerAvatar'),me.username,p.avatar_version);renderAvatar($('composeAvatar'),me.username,p.avatar_version);$('myName').textContent=p.display_name;ownBadge(p.red_verified,p.verification);}catch{}}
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
const badgeInfo={red:['Red Verified','Official BaaiChat designation. Not for sale.',''],blue:['Blue Verified','Approved personal account. This badge does not prove identity.','badgeBlue'],gold:['Gold Verified','Approved business account with an active test subscription.','badgeGold'],gray:['Gray Verified','Official government designation. Not for sale.','badgeGray']};
function badgeKind(red,kind){return red===true?'red':Object.hasOwn(badgeInfo,kind)?kind:null;}
function redBadge(kind='red',interactive=true){
 const info=badgeInfo[kind],b=interactive?btn('✓','redBadge '+info[2]):el('span','redBadge '+info[2],'✓');b.setAttribute('aria-label',info[0]);b.title=info[0]+' — '+info[1];
 if(interactive)b.onclick=e=>{e.preventDefault();e.stopPropagation();let dialog=$('redBadgeDialog');if(!dialog){dialog=el('dialog','badgeDialog');dialog.id='redBadgeDialog';document.body.append(dialog);}const icon=el('div','badgeDialogIcon '+info[2],'✓');const close=btn('Close','secondary');close.onclick=()=>dialog.close();dialog.replaceChildren(icon,el('h2','',info[0]),el('p','',info[1]),close);dialog.showModal();};
 return b;
}
function addBadge(node,red,kind){kind=badgeKind(red,kind);node.querySelector('.redBadge')?.remove();if(kind)node.append(redBadge(kind));}
function ownBadge(red,kind){const link=$('myProfile');kind=badgeKind(red,kind);link.parentElement.querySelector('.redBadge')?.remove();if(kind)link.after(redBadge(kind));}
const setStatus=t=>{$('status').textContent=t;};
const displayTime=t=>new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const privateLink=(name,label='Message')=>{const a=el('a','action messageLink',label);a.href='/messages?to='+encodeURIComponent(name);return a;};
async function request(path,action,extra={}){const r=await fetch(path,{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed.');return j;}
const api=(action,extra)=>request('/api/social',action,extra);
const storyApi=(action,extra)=>request('/api/stories',action,extra);
const privacyApi=(action,extra)=>request('/api/privacy',action,extra);
const verifyApi=(action,extra)=>request('/api/verification',action,extra);
function notificationBadge(total){
 for(const id of ['bellCount','sideCount']){const n=$(id);n.hidden=total===0;n.textContent=total>99?'99+':String(total);}
 $('notificationBell').setAttribute('aria-label',total?'Notifications, '+total+' unread':'Notifications');
 $('sidebarNotifications').setAttribute('aria-label',total?'Notifications, '+total+' unread':'Notifications');
}
const commentHref=(post,comment)=>'/feed?post='+encodeURIComponent(post)+'&comment='+encodeURIComponent(comment);
function renderNotifications(r){
 $('notificationMessages').hidden=!r.messages;
 $('unreadMessageText').textContent=r.messages+' unread message'+(r.messages===1?'':'s');
 $('markNotifications').disabled=!r.unread;
 const list=$('notificationList');list.replaceChildren();
 if(!r.items.length){list.append(el('div','notificationEmpty','You’re all caught up.'));return;}
 for(const item of r.items){
  const row=el('div','notificationRow'+(item.read_at?'':' isUnread'));
  const system=item.kind==='review';
  const description=el('a','notificationDescription');
  description.href=system?'/feed?view=verification':item.kind==='missed'?'/messages?to='+encodeURIComponent(item.username):item.kind==='follow'?profileHref(item.username):'/feed?post='+encodeURIComponent(item.post_id);
  if(item.comment_id)description.href=commentHref(item.post_id,item.comment_id);
  const name=el('strong','',item.display_name||item.username);
  let action;
  if(system)action=' · Your verification application was '+item.event+'.';
  else if(item.kind==='missed')action=item.audio_only?' · Missed audio call':' · Missed video call';
  else if(item.event==='commentlike')action=' liked your comment.';
  else if(item.event==='commentpin')action=' pinned your comment.';
  else if(item.is_reply)action=' replied to your comment.';
  else if(item.kind==='like')action=' liked your post.';
  else if(item.kind==='comment')action=' commented on your post.';
  else action=' followed you.';
  description.append(name,document.createTextNode(action));
  if(item.excerpt)description.append(el('span','notificationExcerpt',item.excerpt));
  description.append(el('small','',displayTime(item.created_at)));
  row.append(system?el('span','avatar','B'):avatar(item.username,item.avatar_version),description);
  if(!item.read_at){const dot=el('span','notificationDot');dot.setAttribute('aria-label','Unread');row.append(dot);}
  description.onclick=async e=>{if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||item.read_at)return;e.preventDefault();try{await api('notification_read',{id:item.id});}catch{}location.href=description.href;};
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
 try{const filters={username:$('modUsername').value.trim().replace(/^@/,''),reported:$('modReported').checked};const [base,story,verification]=await Promise.all([api('mod_list',filters),storyApi('mod_list',filters),verifyApi('admin_list')]);modData={...base,applications:verification.applications,stories:story.stories,audit:[...base.audit,...story.audit.map(x=>({...x,action:x.action+'_story'})),...verification.audit.map(x=>({...x,action:x.action+'_verification'}))].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))};$('modStatus').textContent='';showModeration();}catch(e){$('modStatus').textContent=e.message;}finally{modBusy=false;$('refresh').disabled=false;}
}
$('modSearch').onsubmit=e=>{e.preventDefault();void loadModeration();};$('modReported').onchange=()=>loadModeration();
for(const button of document.querySelectorAll('[data-modtab]'))button.onclick=()=>{modTab=button.dataset.modtab;for(const b of document.querySelectorAll('[data-modtab]'))b.setAttribute('aria-pressed',String(b===button));showModeration();};
function modButton(label,action,target,detail){const b=btn(label,action==='mod_remove'||action==='mod_suspend'?'modDanger':'secondary');b.onclick=()=>{actionDraft={action,...target};$('modActionForm').querySelector('label[for="modReason"]').textContent=target.verificationId?'Review reason (visible to the applicant)':'Moderation reason (private audit log)';$('modActionTitle').textContent=label;$('modActionDetail').textContent=detail;$('modReason').value='';$('modActionStatus').textContent='';$('modActionDialog').showModal();};return b;}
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
 }else if(modTab==='verification'){
  if(!modData.applications.length){box.append(el('div','empty','No verification applications yet.'));return;}
  for(const a of modData.applications){
   const row=el('article','modItem'),head=el('div','modItemHead');head.append(profileLink(a.username),el('small','',a.status));row.append(head,el('p','modPostText',badgeInfo[a.kind][0]+' · '+a.label));
   if(a.reference_url){const ref=el('a','modPhotoLink',a.reference_url);ref.href=a.reference_url;ref.target='_blank';ref.rel='noopener noreferrer';row.append(ref);}
   if(a.review_reason)row.append(el('p','privacyNote',a.review_reason));
   if(a.kind==='blue'&&a.status==='approved'){
    const status=a.payment_waived?'Approved without payment':a.badge==='blue'?'Test subscription active':'Payment required';
    row.append(el('p','reviewBilling',status));
   }
   if(!a.payment_waived&&a.billing_status)row.append(el('p','privacyNote','Stripe test status · '+a.billing_status));
   const buttons=el('div','modItemActions');
   const review=(label,decision,detail)=>modButton(label,'verify_review',{verificationId:a.id,revision:a.revision,decision},detail);
   if(a.status==='pending'){
    if(a.kind==='blue'){
     buttons.classList.add('blueReview');
     const free=review('Approve without payment','approved_without_payment','Activate the blue badge for @'+a.username+' immediately. No subscription is required. You can revoke it later.');
     const paid=review('Approve with payment','approved_with_payment','Approve @'+a.username+' for Blue. The badge requires an active Stripe test subscription. This action does not charge the applicant.');
     free.disabled=!a.can_waive;
     row.append(el('p','privacyNote',a.can_waive?'Free approval activates the badge immediately. Paid approval requires a Stripe test subscription.':'An existing subscription or checkout must be resolved before free approval.'));
     buttons.append(free,paid);
    }else{
     buttons.append(review('Approve','approved',a.kind==='gold'?'Approve Gold for @'+a.username+'. An active test subscription is required.':'Activate Gray for @'+a.username+' after checking the official reference.'));
    }
    buttons.append(review('Decline','declined','Decline the request from @'+a.username+'.'));
   }else if(a.status==='approved'){
    buttons.append(review('Revoke badge','revoked','Remove the badge from @'+a.username+'.'+(a.payment_waived||a.kind==='gray'?'':' Any Stripe test subscription must be managed separately.')));
   }
   row.append(buttons);box.append(row);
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
$('modActionForm').onsubmit=async e=>{e.preventDefault();if(!actionDraft||actionBusy)return;actionBusy=true;$('confirmModAction').disabled=$('cancelModAction').disabled=true;try{const {action,...target}=actionDraft;if(target.verificationId)await verifyApi('admin_review',{id:target.verificationId,revision:target.revision,decision:target.decision,reason:$('modReason').value});else if(target.storyId)await storyApi(action,{id:target.storyId,reason:$('modReason').value});else await api(action,{...target,reason:$('modReason').value});$('modActionDialog').close();await loadModeration();}catch(e){$('modActionStatus').textContent=e.message;}finally{actionBusy=false;$('confirmModAction').disabled=$('cancelModAction').disabled=false;}};
const audienceLabels={public:'Everyone',followers:'Followers',only_me:'Only me'};
function setupAudiences(){
 for(const picker of [$('postAudience'),$('clipAudience')]){
  picker.replaceChildren();
  for(const [value,label] of Object.entries(audienceLabels)){
   if(value==='public'&&me.private_profile!==false)continue;
   picker.add(new Option(label,value));
  }
 }
}
const myListings=params.get('mine')==='1';
const shopQuery=(params.get('q')||'').trim().slice(0,60);
function openListing(show){
 $('composerCard').hidden=!show;
 $('sellItem').setAttribute('aria-expanded',String(show));
 $('sellItem').textContent=show?'Close':'＋ Sell';
 if(show)$('listingPrice').focus();
}
function calculateWeek(){
 const form=$('profitCheck'),output=$('profitResult');
 if(!form.checkValidity()){output.textContent='Enter all four values, including zeros.';return;}
 const [users,ads,fees,costs]=Array.from(form.querySelectorAll('input'),field=>field.valueAsNumber);
 const revenue=Math.round(ads*100)+Math.round(fees*100),spent=Math.round(costs*100);
 const net=revenue-spent,target=Math.floor(revenue*0.8);
 const dollars=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
 const decision=revenue>0&&spent<=target?'20% margin target met.':'Hold expansion.';
 output.textContent=decision+' Weekly result '+dollars(net)+'. Revenue per active user '+dollars(revenue/users)+
  '. Cost per active user '+dollars(spent/users)+'. Spending target '+dollars(target)+' or less.';
}
$('profitCheck').oninput=calculateWeek;
$('profitCheck').onsubmit=e=>{e.preventDefault();calculateWeek();};
function setupShop(){
 $('pageTitle').textContent='Shop';
 $('pageSubtitle').textContent='Find items from your community.';
 $('shopTools').hidden=$('listingFields').hidden=false;
 $('listingPrice').disabled=false;
 $('listingPrice').required=$('postBody').required=true;
 $('postBody').placeholder='What are you selling? Include condition and pickup or shipping options.';
 $('postBody').setAttribute('aria-label','Item name and description');
 $('postPhoto').accept='image/jpeg,image/png,image/webp';
 $('postPhoto').setAttribute('aria-label','Add photo');
 const pick=$('postPhoto').closest('label');
 pick.title=pick.querySelector('span').textContent='Add photo';
 $('newPost').textContent='Sell an item ＋';
 $('mobilePost').setAttribute('aria-label','Sell an item');
 $('publish').textContent='List item';
 $('shopSearch').value=shopQuery;
 $('mineFilter').disabled=!myListings;
 $(myListings?'shopMine':'shopBrowse').setAttribute('aria-current','page');
 $('sellItem').onclick=()=>openListing($('composerCard').hidden);
 openListing(false);
}
function signedIn(user){me=user;$('signedOut').hidden=!!me;$('workspace').hidden=!me;$('topUser').hidden=!me;if(!me){document.body.classList.remove('openingClips');window.bcAuthNavigation.requireSignIn();return;}$('identity').textContent='@'+me.username;window.bcHeaderAccount(me);$('myName').textContent=me.username;ownBadge(me.red_verified,me.verification);$('myHandle').textContent='@'+me.username;$('myAvatar').textContent=$('composeAvatar').textContent=initial(me.username);
 setupAudiences();
 $('myAvatar').href=$('composeAvatar').href=$('myProfile').href=$('myProfileButton').href=$('mobileProfile').href=profileHref(me.username);
 for(const link of document.querySelectorAll('[data-nav],[data-mobile]'))if((link.dataset.nav||link.dataset.mobile)===(mode==='latest'?'all':mode))link.setAttribute('aria-current','page');
 if(mode==='profile'&&profileUser===me.username){$('myProfileButton').setAttribute('aria-current','page');$('mobileProfile').setAttribute('aria-current','page');}
 $('feedTabs').hidden=mode==='explore'||mode==='profile'||mode==='post'||mode==='moderation'||mode==='clips'||mode==='privacy'||mode==='verification';
 for(const link of $('feedTabs').querySelectorAll('a'))if(link.dataset.view===mode)link.setAttribute('aria-current','page');
 $('composerCard').hidden=mode==='explore'||mode==='saved'||mode==='post'||mode==='moderation'||mode==='clips'||mode==='privacy'||mode==='verification'||mode==='profile'&&profileUser!==me.username;
 const moderator=me.is_moderator===true&&me.red_verified===true;$('adminNav').hidden=$('adminTop').hidden=!moderator;
 if(mode==='moderation'){$('pageTitle').textContent='Moderation';$('pageSubtitle').textContent='Review reports and manage platform safety.';$('modPanel').hidden=false;$('modControls').hidden=!moderator;$('posts').hidden=true;if(moderator)void loadModeration();else $('modStatus').textContent='Moderator access required.';}
 else if(mode==='verification'){$('pageTitle').textContent='Verification';$('pageSubtitle').textContent='Build trust with your community.';$('verificationPanel').hidden=false;$('posts').hidden=true;void loadVerification().then(async()=>{if(params.get('billing')==='returned'&&verifyState?.application&&!verifyState.application.payment_waived){try{await verifyApi('refresh');await loadVerification();void loadMyAvatar();}catch(e){$('verificationStatus').textContent=e.message;}}});}else if(mode==='shop'){setupShop();}else if(mode==='privacy'){$('pageTitle').textContent='Privacy & safety';$('pageSubtitle').textContent='Manage who can see your content and contact you.';$('privacyPanel').hidden=false;$('posts').hidden=true;void loadPrivacy();}else if(mode==='clips'){document.body.classList.add('clipsMode');setupClipOrder();$('pageTitle').textContent='B-Clips';$('pageSubtitle').textContent='Short videos. Real moments.';$('clipTools').hidden=false;$('newPost').textContent='Create clip ＋';}else if(mode==='post'){$('pageTitle').textContent='Post';$('pageSubtitle').textContent='';}else if(mode==='profile'){document.body.classList.add('profileMode');$('pageTitle').textContent='Profile';$('pageSubtitle').textContent='';void loadProfile();}else if(mode==='explore'){document.body.classList.add('exploreMode');$('pageTitle').textContent='Explore';$('pageSubtitle').textContent='Find people, topics and new perspectives.';initExplore();}else if(mode==='latest'){$('pageTitle').textContent='Latest';$('pageSubtitle').textContent='Newest posts first.';}else if(mode==='all'){$('pageSubtitle').textContent='Recommended based on follows, likes and saves.';}else if(mode==='saved'){$('pageTitle').textContent='Saved posts';$('pageSubtitle').textContent='Only you can see your saved list.';}else if(mode==='following'){$('pageTitle').textContent='Following';$('pageSubtitle').textContent='Updates from people you follow, plus your own.';}
 if(mode==='all'||mode==='latest'||mode==='following'){$('storyShelf').hidden=false;void loadStories();}if(mode!=='moderation'&&mode!=='privacy'&&mode!=='verification')void loadFeed(false,enterClips);void loadMyAvatar();void refreshNotifications();clearInterval(notificationTimer);notificationTimer=setInterval(()=>{if(!document.hidden)void refreshNotifications();},6000);if(location.hash==='#compose')focusComposer();if(location.hash==='#real-time')openNotifications();}

function focusComposer(){if(mode==='shop'){openListing(true);return;}if(mode==='clips'){openClipUpload();return;}if($('composerCard').hidden){location.href='/feed#compose';return;}$('composerCard').scrollIntoView({block:'center',behavior:'smooth'});$('postBody').focus({preventScroll:true});}
$('newPost').onclick=$('mobilePost').onclick=focusComposer;
$('logout').onclick=async()=>{try{await request('/api/account','logout');clipSession.reset();location.reload();}catch(e){setStatus(e.message);}};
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
$('postPhoto').onchange=async()=>{const file=$('postPhoto').files[0];if(!file||publishing)return;
 if(clipType(file)||file.type.startsWith('video/')){
  if(mode==='shop'){$('postPhoto').value='';$('postPhotoStatus').textContent='Choose a photo for your listing.';return;}
  // A video post uses the same publisher, privacy checks and post ID as any B-Clip.
  $('postPhoto').value='';
  const caption=$('postBody').value.trim();
  if(postPhotoBusy||postPhotoDraft){$('postPhotoStatus').textContent='Remove the photo before adding a video.';return;}
  if(caption.length>300){$('postPhotoStatus').textContent='Shorten your text to 300 characters for a B-Clip, then select the video again.';return;}
  $('postPhotoStatus').textContent='';
  void openClipUpload(file,caption);
  return;
 }
 const task=++postPhotoTask;postPhotoBusy=true;$('publish').disabled=true;$('postPhotoStatus').textContent='Preparing photo…';try{
 const result=await preparePostPhoto(file);if(task!==postPhotoTask)return;
 if(postPhotoUrl)URL.revokeObjectURL(postPhotoUrl);postPhotoUrl=URL.createObjectURL(result.blob);postPhotoDraft=result.encoded;$('postPhotoImage').src=postPhotoUrl;$('postPhotoPreview').hidden=false;$('postPhotoStatus').textContent='';
 }catch(e){if(task===postPhotoTask){$('postPhotoStatus').textContent=e.message||'Unable to open image.';$('postPhoto').value='';}}finally{if(task===postPhotoTask){postPhotoBusy=false;$('publish').disabled=publishing;}}};
$('removePostPhoto').onclick=()=>{if(!publishing)clearPostPhoto();};
$('postBody').oninput=()=>{$('counter').textContent=$('postBody').value.length+'/1000';};
$('postForm').onsubmit=async e=>{
 e.preventDefault();
 if(publishing||postPhotoBusy)return;
 const body=$('postBody').value.trim(),audience=$('postAudience').value;
 if(!body&&!postPhotoDraft){$('postPhotoStatus').textContent='Write a message or add a photo or video.';return;}
 publishing=true;
 const controls=[...(mode==='shop'?[$('listingPrice'),$('postBody'),$('sellItem')]:[]),$('publish'),$('postPhoto'),$('removePostPhoto'),$('postAudience')];
 controls.forEach(control=>control.disabled=true);
 setStatus('');$('postPhotoStatus').textContent=postPhotoDraft?'Uploading photo…':'';
 try{
  const result=await api('post',{body,audience,...(mode==='shop'?{priceCents:Math.round($('listingPrice').valueAsNumber*100)}:{}),...(postPhotoDraft?{photo:postPhotoDraft,alt:$('postPhotoAlt').value}:{})});
  $('postBody').value='';$('counter').textContent='0/1000';clearPostPhoto();
  if(mode==='shop'){
   $('listingPrice').value='';
   location.assign('/feed?view=shop&mine=1');
   return;
  }
  if(result.audience!==audience&&result.audience==='followers'){
   $('postAudience').value='followers';
   $('postPhotoStatus').textContent='Shared with followers because your account is private.';
  }
  await loadFeed();
  if(mode==='profile')void loadProfile();
 }catch(e){$('postPhotoStatus').textContent=e.message;}
 finally{publishing=false;controls.forEach(control=>control.disabled=false);}
};
$('peopleForm').onsubmit=async e=>{e.preventDefault();const box=$('peopleResult');box.textContent='Searching…';try{const {people}=await api('people',{username:$('findName').value.trim().replace(/^@/,'')});box.replaceChildren();if(!people.length){box.textContent='No matching user.';return;}for(const p of people){const row=el('div','person');row.append(avatar(p.username,p.avatar_version),profileLink(p.username));addBadge(row,p.red_verified,p.verification);if(!p.mine)row.append(privateLink(p.username));box.append(row);}}catch(e){box.textContent=e.message;}};
// Explore uses real public activity; no synthetic trends or creators.
let discoveryLoading=false;
function initExplore(){
 $('discoveryPanel').hidden=false;
 $('discoveryQuery').value=exploreQuery;
 $('topicSection').hidden=!!exploreQuery;
 $('creatorTitle').textContent=exploreQuery?'People':'Creators to discover';
 $('exploreResultsTitle').textContent=exploreQuery?'Results for '+exploreQuery:'Discover posts';
 if(exploreQuery.startsWith('@')){$('exploreResultsTitle').parentElement.hidden=true;$('posts').hidden=true;}
 for(const link of $('exploreFilters').querySelectorAll('a')){
   link.href=exploreHref(exploreQuery,link.dataset.filter);
   if(link.dataset.filter===exploreFilter)link.setAttribute('aria-current','page');
 }
 void loadDiscovery();
}
async function loadDiscovery(){
 if(discoveryLoading)return;discoveryLoading=true;$('discoveryStatus').textContent='';
 try{
   const {people,topics}=await api('discover_summary',{q:exploreQuery});
   const tags=$('discoveryTopics');tags.replaceChildren();
   for(const t of topics){
     const link=el('a','topicChip');link.href=exploreHref('#'+t.tag,'latest');
     const glyph=el('span','topicGlyph','#');glyph.setAttribute('aria-hidden','true');
     const info=el('span','topicMeta');info.append(el('strong','','#'+t.tag),el('small','',t.posts+' '+(t.posts===1?'post':'posts')));
     link.append(glyph,info);tags.append(link);
   }
   if(!topics.length&&!exploreQuery){const empty=el('p','discoveryEmpty','Trending topics appear as people share hashtags.');tags.replaceChildren(empty);empty.classList.add('topicEmpty');}
   const creators=$('discoveryCreators');creators.replaceChildren();creators.classList.toggle('noCreators',!people.length);
   for(const p of people){
     const card=el('article','creatorCard'),picture=avatar(p.username,p.avatar_version,false),title=el('span','nameRow');
     title.append(profileLink(p.username,p.display_name));addBadge(title,p.red_verified,p.verification);
     const photoLink=profileLink(p.username,'','creatorPhotoLink');photoLink.setAttribute('aria-label','View @'+p.username);photoLink.append(picture);
     card.append(photoLink,title,el('small','','@'+p.username));
     if(!p.mine){
       const follow=btn('Follow','creatorFollow');
       const update=()=>{follow.textContent=p.followed?'Following':p.requested?'Requested':p.private_profile?'Request to follow':'Follow';follow.setAttribute('aria-pressed',String(!!(p.followed||p.requested)));};
       update();follow.onclick=async()=>{follow.disabled=true;try{const r=await api('follow',{username:p.username,active:!p.followed&&!p.requested});p.followed=r.followed;p.requested=r.requested;update();}catch(e){$('discoveryStatus').textContent=e.message;}finally{follow.disabled=false;}};
       card.append(follow);
     }
     creators.append(card);
   }
   if(!people.length)creators.append(el('p','discoveryEmpty',exploreQuery?'No matching people.':'New public creators will appear here as they share posts.'));
 }catch(e){$('discoveryStatus').textContent=e.message;}
 finally{discoveryLoading=false;}
}
function postTextWithTags(text){
 const p=el('p','postText'),pattern=/(^|[^a-z0-9_])(#([a-z0-9_]{2,32}))(?![a-z0-9_])/gi;
 let last=0;
 for(const m of text.matchAll(pattern)){
   const at=m.index+m[1].length;
   p.append(document.createTextNode(text.slice(last,at)));
   const a=el('a','postHashtag',m[2]);a.href=exploreHref(m[2].toLowerCase(),'latest');p.append(a);last=at+m[2].length;
 }
 p.append(document.createTextNode(text.slice(last)));return p;
}
// For You ranks only posts already returned by the access-checked clips feed.
// Keep coarse playback buckets in this tab, without sending watch events to the server.
function createClipSession(){
 const key='bc.clips.v1',history=new Map(),hidden=new Set();
 let owner,enabled=true,epoch=0;
 const persist=()=>{
  try{
   if(owner)sessionStorage.setItem(key,JSON.stringify({owner,history:[...history],hidden:[...hidden]}));
  }catch{} // Private browsing may block storage. In-memory ranking still works.
 };
 function reset(){
  epoch++;history.clear();hidden.clear();
  try{sessionStorage.removeItem(key)}catch{}
 }
 function start(id,active=true){
  owner=id;enabled=active;epoch++;history.clear();hidden.clear();
  try{
   const data=JSON.parse(sessionStorage.getItem(key));
   if(!data)return;
   if(!id||data.owner!==id)return reset();
   for(const [post,points] of data.history.slice(-150)){
    if(typeof post==='string'&&[-4,0,2,5].includes(points))history.set(post,points);
   }
   for(const post of data.hidden.slice(-100))if(typeof post==='string')hidden.add(post);
  }catch{reset()}
 }
 function dismiss(p,value=true){
  const id=String(p.id);
  if(value&&!p.mine){
   hidden.add(id);
   if(hidden.size>100)hidden.delete(hidden.values().next().value);
  }else hidden.delete(id);
  persist();
 }
 const dismissed=p=>hidden.has(String(p.id));
 const seen=p=>history.has(String(p.id))||!!p.liked||!!p.saved;
 function record(post,seconds,duration,skipped=false){
  if(!enabled||dismissed(post)||!Number.isFinite(duration)||duration<=0||!Number.isFinite(seconds)||seconds<.25)return;
  const ratio=seconds/duration;
  const points=ratio>=.85?5:ratio>=.5||seconds>=15?2:skipped&&seconds<2&&ratio<.25?-4:seconds>=2?0:null;
  const id=String(post.id),old=history.get(id);
  if(points===null||points===old||old>0&&points<old)return;
  history.delete(id);history.set(id,points);
  if(history.size>150)history.delete(history.keys().next().value);
  persist();
 }
 function observe(video,p,visible){
  let last=null,total=0,generation=epoch;
  function sample(){
   if(generation!==epoch){last=null;total=0;generation=epoch}
   if(!enabled||document.hidden||video.paused||video.seeking||video.error||!visible()){last=null;return}
   const now=performance.now(),pos=video.currentTime;
   if(last){
    const dt=(now-last.now)/1000,delta=pos-last.pos;
    if(dt>0&&dt<1.5&&delta>0&&delta<=dt*video.playbackRate+.12){
     total+=delta;
     record(p,total,video.duration);
    }
   }
   last={now,pos};
  }
  for(const type of ['playing','timeupdate'])video.addEventListener(type,sample);
  for(const type of ['pause','seeking','waiting','error'])video.addEventListener(type,()=>{last=null});
  return ()=>{
   if(generation===epoch&&!document.hidden&&!video.error)record(p,total,video.duration,true);
   last=null;total=0;
  };
 }
 // A like or a long watch favors other clips by that creator and related tags.
 // Each clip contributes once, even if it loops. No popularity threshold for discovery.
 function rank(rows,previous,context=rows,selected=null){
  if(!enabled)return rows;
  const creators=new Map(),topics=new Map();
  const tags=p=>new Set((p.body||'').toLowerCase().match(/#[a-z0-9_]{2,32}\b/g)?.slice(0,6));
  const add=(map,k,n)=>map.set(k,(map.get(k)||0)+n);
  for(const p of context){
   if(p.mine)continue;
   const points=dismissed(p)?-10:p.liked?7:p.saved?5:history.get(String(p.id))||0;
   if(!points)continue;
   add(creators,p.username,points);
   for(const tag of tags(p))add(topics,tag,points);
  }
  const queue=rows.filter(p=>!dismissed(p)||String(p.id)===selected).map((p,i)=>{
   const author=creators.get(p.username)||0;
   let related=0;
   for(const tag of tags(p))related+=topics.get(tag)||0;
   const watched=seen(p);
   const score=Math.max(-10,Math.min(9,author))+Math.max(-5,Math.min(5,related*.6))
    +(p.followed?2:0)+Math.min(2,Math.log1p((p.likes||0)+(p.comments||0))*.55)
    -Math.min(i*.16,4);
   return {p,seen:watched,score,fresh:!p.mine&&!p.followed&&!watched&&author===0&&related>=0};
  }).sort((a,b)=>Number(a.seen)-Number(b.seen)||b.score-a.score);
  const result=[],used=new Set();
  while(queue.length){
   const unseen=!queue[0].seen;
   let idx=-1;
   // Leave space for an unfamiliar, low-exposure creator every fifth slot.
   if(unseen&&result.length%5===4)idx=queue.findIndex(x=>x.fresh&&!used.has(x.p.username)&&x.p.username!==previous);
   if(idx<0)idx=queue.findIndex(x=>x.seen===queue[0].seen&&x.p.username!==previous);
   const [{p}]=queue.splice(Math.max(idx,0),1);
   result.push(p);used.add(p.username);previous=p.username;
  }
  return result;
 }
 return {start,record,observe,dismiss,dismissed,rank,reset,
  needsMore:rows=>enabled&&rows.filter(p=>!seen(p)&&!dismissed(p)).length<5};
}
const clipSession=createClipSession();
const forYou=params.get('order')!=='latest';
let clipCursor,clipContext=[];
function setupClipOrder(){
 clipSession.start(me.id,forYou);
 const nav=el('nav','clipOrder');
 nav.setAttribute('aria-label','B-Clips order');
 for(const [title,href,active] of [['For You','/feed?view=clips',forYou],['Latest','/feed?view=clips&order=latest',!forYou]]){
  const a=el('a','',title);a.href=href;
  if(active)a.setAttribute('aria-current','page');
  nav.append(a);
 }
 document.querySelector('.clipIntro p').replaceWith(nav);
 const hint=document.querySelector('.clipHint');
 hint.textContent=forYou?'Likes, watch time & skips · This tab only. ':'Newest first. Watch history is paused.';
 if(forYou){
  const reset=btn('Reset','clipReset');
  reset.setAttribute('aria-label','Reset watch history and hidden clips');
  reset.onclick=()=>{clipSession.reset();location.assign('/feed?view=clips')};
  hint.append(reset);
 }
}
function clipFeedback(article,media,video,p){
 const button=btn('','clipDismiss');
 button.title='Not interested';button.setAttribute('aria-label',button.title);
 media.append(button);
 const note=el('div','clipDismissed'),undo=btn('Undo','clipReset');
 note.setAttribute('role','status');note.hidden=true;
 note.append('Hidden from For You',undo);article.append(note);
 function hide(value){
  clipSession.dismiss(p,value);
  if(value){video.pause();clipObserver?.unobserve(media)}
  else clipObserver?.observe(media);
  article.classList.toggle('isDismissed',value);
  note.hidden=!value;
 }
 button.onclick=()=>{hide(true);undo.focus({preventScroll:true})};
 undo.onclick=()=>{hide(false);button.focus({preventScroll:true})};
 return hide;
}
async function loadFeed(append=false,launch=false){if(busy||mode==='explore'&&exploreQuery.startsWith('@'))return;busy=true;$('refresh').disabled=$('more').disabled=true;setStatus('');try{const ranked=mode==='all'||mode==='explore';
const r=ranked?await api('discover_feed',{kind:mode==='all'?'recommended':exploreFilter,q:mode==='explore'?exploreQuery:'',exclude:append?posts.map(p=>String(p.id)):[]}):await api('feed',{mode:mode==='latest'?'all':mode,...(mode==='shop'?{mine:myListings,q:shopQuery}:{}),...(mode==='profile'?{username:profileUser}:mode==='post'?{postId}:{}),...(append&&mode==='clips'?{before:clipCursor}:append&&posts.length?{before:posts.at(-1).id}:{})});
 // Preserve the original server cursor before ranking or inserting a shared clip.
 if(mode==='clips'){
  // Look one page further when the first batch has few new recommendations.
  const before=r.posts.at(-1)?.id;
  if(before&&r.more&&clipSession.needsMore?.(r.posts)){
   try{
    const next=await api('feed',{mode:'clips',before});
    r.posts.push(...next.posts);r.more=next.more;
   }catch{} // A failed prefetch can be retried from Load more.
  }
  clipCursor=r.posts.at(-1)?.id;
 }
 const target=!append&&mode==='clips'?params.get('clip'):null;
 if(target!==null){
  // A shared or ranked clip may be older than the newest page. Fetch just that
  // post through the existing access-checked feed, never from an arbitrary URL.
  const valid=/^[1-9]\d{0,18}$/.test(target)&&BigInt(target)<=9223372036854775807n;
  if(valid&&!r.posts.some(p=>String(p.id)===target)){
   const {posts:[match]}=await api('feed',{mode:'post',postId:target});
   if(match?.has_clip&&!match.removed)r.posts.unshift(match);
  }
  params.delete('clip');
 }
 if(mode==='clips'){
  if(append)r.posts=r.posts.filter(item=>!posts.some(post=>post.id===item.id));
  clipContext=append?[...clipContext,...r.posts]:r.posts;
  r.posts=clipSession.rank(r.posts,append?posts.at(-1)?.username:null,clipContext,target);
 }
 posts=append?[...posts,...r.posts]:r.posts;more=r.more;if(!append&&mode==='clips'&&params.has('published')&&posts.some(p=>String(p.id)===params.get('published')))setStatus('B-Clip published successfully.');if(append){for(const p of r.posts)$('posts').append(renderPost(p));}else render();$('more').hidden=!more;
 if(!append&&mode==='clips'&&(launch||target!==null)){
  const selected=target??params.get('published');
  const cards=Array.from($('posts').children).filter(x=>clipCards.has(x));
  const article=selected===null?cards[0]:cards.find(x=>String(clipCards.get(x).p.id)===selected);
  if(article){
   await watchClip(article);
   if(selected!==null)document.querySelector('.clipViewer')?.addEventListener('close',()=>{
    const url=new URL(location.href);url.searchParams.delete('clip');url.searchParams.delete('published');
    history.replaceState(history.state,'',url);
   },{once:true});
  }else if(selected!==null)setStatus('This B-Clip is unavailable or private.');
 }
 }catch(e){setStatus(e.message);}finally{if(launch)document.body.classList.remove('openingClips');busy=false;$('refresh').disabled=$('more').disabled=false;}}
$('refresh').onclick=()=>{if(mode==='explore')void loadDiscovery();if(mode==='moderation')return loadModeration();if(mode==='privacy')return loadPrivacy();if(mode==='verification')return loadVerification();if(mode==='all'||mode==='latest'||mode==='following')void loadStories();return loadFeed();};$('more').onclick=()=>loadFeed(true);
function render(){const box=$('posts');clipObserver?.disconnect();previewObserver?.disconnect();box.replaceChildren();if(!posts.length){box.append(el('div','card empty',mode==='shop'?(shopQuery?'No matching items. Try a different search.':myListings?'You have no listings yet. Choose Sell to list an item.':'No items for sale yet. Be the first to list one.'):mode==='explore'?(exploreQuery?'No matching public posts.':exploreFilter==='popular'?'No popular posts this week. Try Latest.':exploreFilter==='clips'?'No public B-Clips yet.':'No public posts yet.'):mode==='clips'?'No clips to show here. Try Latest or load more.':mode==='saved'?'No saved posts yet.':mode==='following'?'Follow people to see their updates here.':mode==='profile'?'No posts yet.':mode==='post'?'This post is no longer available.':'No posts yet. Share the first update.'));return;}for(const p of posts)box.append(renderPost(p));}
function attachComments(post,panel,toggle,updateCount){
 const list=el('div','commentList'),form=el('form','commentForm'),input=el('input');
 const send=el('button','','Send'),older=btn('Show older comments','quiet olderComments');
 const notice=el('p','commentNotice'),context=el('div','replyContext'),label=el('span'),cancel=btn('Cancel','quiet');
 const focusId=mode==='post'&&post.id===postId?params.get('comment'):null;
 let reply=null,cursor=null,comments=[],pending=false;
 notice.setAttribute('role','status');
 input.placeholder='Write a comment…';
 input.setAttribute('aria-label','Write a comment');
 input.maxLength=500;input.required=true;
 send.type='submit';form.append(input,send);
 context.hidden=older.hidden=true;
 context.append(label,cancel);
 panel.append(list,older,notice,context,form);
 const picker=el('input','sr'),attach=btn('','secondary commentAttach');
 const preview=el('div','commentPreview'),thumb=el('img'),remove=btn('Remove','quiet');
 const mediaLabel=el('span');
 let attachment=null;
 picker.type='file';picker.accept='image/jpeg,image/png,image/webp,image/gif';
 picker.hidden=true;
 attach.title='Add a photo or GIF';
 attach.setAttribute('aria-label',attach.title);
 attach.append(el('i','photoIcon'),el('span','','GIF'));
 form.prepend(attach);
 preview.hidden=true;
 preview.append(thumb,mediaLabel,remove);
 panel.insertBefore(picker,form);
 panel.insertBefore(preview,form);
 function clearMedia(){
   attachment=null;
   input.required=true;
   preview.hidden=true;
   thumb.removeAttribute('src');
   picker.value='';
 }
 remove.onclick=()=>{if(!pending){clearMedia();notice.textContent='';attach.focus();}};
 attach.onclick=()=>{if(!pending)picker.click();};
 picker.onchange=()=>{
   const file=picker.files[0];
   picker.value='';
   if(!file||pending)return;
   void task(async()=>{
     notice.textContent='Preparing image…';
     const gif=file.type==='image/gif';
     let blob,encoded;
     if(gif){
       if(!file.size||file.size>1000000)throw Error('Choose a GIF up to 1 MB.');
       const bytes=new Uint8Array(await file.arrayBuffer());
       const w=bytes[6]+bytes[7]*256,h=bytes[8]+bytes[9]*256;
       if(!w||!h||w>1024||h>1024)throw Error('GIFs must fit within 1024 × 1024 pixels.');
       let binary='';
       for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
       encoded=btoa(binary);
       blob=file;
     }else{
       ({blob,encoded}=await preparePostPhoto(file));
     }
     const url=URL.createObjectURL(blob);
     try{
       const probe=new Image();probe.src=url;await probe.decode();
       thumb.src=url;
       await thumb.decode();
     }catch{throw Error('Unable to preview this file. Choose another image.');}
     finally{URL.revokeObjectURL(url);}
     attachment={media:encoded,mediaType:blob.type};
     thumb.alt=gif?'GIF preview':'Photo preview';
     mediaLabel.textContent=gif?'GIF':'Photo';
     input.required=false;
     preview.hidden=false;
     notice.textContent='';
     preview.scrollIntoView({block:'nearest'});
   });
 };


 function setReply(c){
   reply=c;
   context.hidden=!c;
   label.textContent=c?'Replying to @'+c.username:'';
   input.placeholder=c?'Write a reply…':'Write a comment…';
   input.setAttribute('aria-label',c?label.textContent:'Write a comment');
   send.textContent=c?'Reply':'Send';
 }
 cancel.onclick=()=>{setReply(null);input.focus();};
 input.onkeydown=e=>{if(e.key==='Escape'&&reply){e.preventDefault();setReply(null);}};

 async function task(fn){
   if(pending)return;
   pending=true;
   notice.textContent='';
   panel.setAttribute('aria-busy','true');
   attach.disabled=remove.disabled=older.disabled=send.disabled=cancel.disabled=true;
   try{await fn();}
   catch(e){notice.textContent=e.message;}
   finally{
     pending=false;
     attach.disabled=remove.disabled=older.disabled=send.disabled=cancel.disabled=false;
     panel.setAttribute('aria-busy','false');
   }
 }
 function editComment(c){
   if(pending||!c.mine)return;
   const dialog=el('dialog','modDialog commentEditor'),editor=el('form');
   const title=el('h2','',c.reply_to?'Edit reply':'Edit comment');
   const field=el('textarea'),controls=el('div','modDialogActions');
   const count=el('small'),error=el('p','editError');
   const discard=btn('Cancel','secondary'),save=el('button','','Save');
   dialog.setAttribute('aria-label',title.textContent);
   field.setAttribute('aria-label',title.textContent);
   field.rows=4;field.maxLength=500;field.required=!c.media_type;field.value=c.body;
   error.setAttribute('role','alert');
   save.type='submit';
   function validate(){
     count.textContent=field.value.length+' / 500';
     save.disabled=(!c.media_type&&!field.value.trim())||field.value.trim()===c.body||field.value.length>500;
   }
   field.oninput=validate;
   validate();
   controls.append(discard,save);
   editor.append(title,field,count,error,controls);
   dialog.append(editor);
   dialog.onclose=()=>dialog.remove();
   dialog.oncancel=e=>{if(field.readOnly)e.preventDefault();};
   discard.onclick=()=>dialog.close();
   editor.onsubmit=async e=>{
     e.preventDefault();
     if(save.disabled)return;
     save.disabled=discard.disabled=field.readOnly=true;
     save.textContent='Saving…';
     error.textContent='';
     try{
       const result=await api('edit_comment',{postId:post.id,commentId:c.id,revision:c.revision,body:field.value});
       c.body=result.body;c.revision=result.revision;
       for(const entry of comments){
         if(entry.reply_to===c.id)entry.reply_excerpt=Array.from(c.body).slice(0,90).join('')||(c.media_type==='image/gif'?'GIF':'Photo');
       }
       dialog.close();
       draw();
       const changed=[...list.children].find(node=>node.dataset.commentId===c.id);
       changed?.querySelector('.editComment').focus({preventScroll:true});
       changed?.scrollIntoView({block:'nearest'});
     }catch(err){
       error.textContent=err.message;
       discard.disabled=field.readOnly=false;
       save.textContent='Save';
       validate();
     }
   };
   document.body.append(dialog);
   dialog.showModal();
   field.focus();
   field.setSelectionRange(field.value.length,field.value.length);
 }
 function renderComment(c){
   const row=el('div','comment'),main=el('div','commentMain'),nameRow=el('span','nameRow');
   row.dataset.commentId=c.id;
   if(c.id===focusId){
     row.classList.add('linkedComment');
     row.tabIndex=-1;
     row.setAttribute('aria-current','true');
   }
   const byline=el('div','commentByline'),tools=el('div','commentTools');
   nameRow.append(profileLink(c.username));addBadge(nameRow,c.red_verified,c.verification);
   byline.append(nameRow);
   if(c.revision>0)byline.append(el('span','editedLabel','Edited'));
   if(c.pinned){
     row.classList.add('isPinned');
     byline.append(el('span','pinnedLabel','Pinned by creator'));
   }
   if(c.creator_liked)byline.append(el('span','creatorLike','♥ Liked by creator'));
   main.append(byline);
   if(c.reply_to){
     row.classList.add('isReply');
     const quote=el('div','replyQuote');
     quote.append(el('strong','','↳ @'+c.reply_username+' '),document.createTextNode(c.reply_excerpt));
     main.append(quote);
   }
   if(c.body)main.append(el('p','',c.body));
   if(c.media_type){
     const link=el('a','commentImage'),photo=el('img');
     link.href='/comment-media?id='+encodeURIComponent(c.id);
     link.target='_blank';link.rel='noopener';
     photo.loading='lazy';photo.decoding='async';
     photo.alt=(c.media_type==='image/gif'?'GIF':'Photo')+' from @'+c.username;
     photo.onerror=()=>link.replaceWith(el('small','editedLabel','Image unavailable'));
     photo.src=link.href;
     link.append(photo);main.append(link);
   }
   const respond=btn('Reply','quiet respond');
   respond.onclick=()=>{
     if(pending)return;
     setReply(c);
     input.focus({preventScroll:true});
     form.scrollIntoView({block:'center'});
   };
   tools.append(respond);
   if(post.mine){
     const heart=btn(c.creator_liked?'Unlike':'Like','quiet commentHeart');
     const pin=btn(c.pinned?'Unpin':'Pin','quiet commentPin');
     heart.setAttribute('aria-pressed',String(c.creator_liked));
     pin.setAttribute('aria-pressed',String(c.pinned));
     heart.onclick=()=>task(async()=>{
       const r=await api('like_comment',{postId:post.id,commentId:c.id,active:!c.creator_liked});
       c.creator_liked=r.active;
       const next=renderComment(c);
       row.replaceWith(next);
       next.querySelector('.commentHeart').focus({preventScroll:true});
     });
     pin.onclick=()=>task(async()=>{
       const r=await api('pin_comment',{postId:post.id,commentId:c.id,active:!c.pinned});
       for(const item of comments)item.pinned=r.active&&item.id===c.id;
       draw();
       const selected=[...list.children].find(node=>node.dataset.commentId===c.id);
       selected?.querySelector('.commentPin').focus({preventScroll:true});
       selected?.scrollIntoView({block:'nearest'});
     });
     tools.append(heart,pin);
   }
   if(c.mine){
     const edit=btn('Edit','quiet editComment');
     edit.onclick=()=>editComment(c);
     tools.append(edit);
     const del=btn('Delete','quiet deleteComment');
     del.onclick=()=>task(async()=>{
       if(!confirm('Delete your comment?'))return;
       await api('delete_comment',{postId:post.id,commentId:c.id});
       if(reply?.id===c.id)setReply(null);
       updateCount(-1);
       comments=comments.filter(item=>item.id!==c.id);
       for(const item of comments)if(item.reply_to===c.id)item.reply_to=null;
       draw();
       if(!comments.length&&cursor)await loadPage(true);
     });
     tools.append(del);
   }else tools.append(privateLink(c.username));
   const copy=btn('Copy link','quiet copyComment');
   copy.setAttribute('aria-label','Copy link to comment by @'+c.username);
   copy.onclick=async()=>{
     const link=new URL(commentHref(post.id,c.id),location.origin).href;
     try{
       await navigator.clipboard.writeText(link);
       copy.textContent='Copied';
       setTimeout(()=>{copy.textContent='Copy link';},1800);
     }catch{
       window.prompt('Copy this comment link',link);
     }
   };
   tools.append(copy);
   main.append(tools);
   row.append(avatar(c.username,c.avatar_version),main);
   return row;
 }

 function draw(){
   // Replies stay in their thread without increasing indentation on a phone.
   const byId=new Map(comments.map(c=>[c.id,c]));
   const roots=[],children=new Map();
   for(const c of comments){
     if(c.pinned||!byId.has(c.reply_to))roots.push(c);
     else{
       if(!children.has(c.reply_to))children.set(c.reply_to,[]);
       children.get(c.reply_to).push(c);
     }
   }
   const newest=(a,b)=>a.id.length-b.id.length||a.id.localeCompare(b.id);
   roots.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||newest(b,a));
   const stack=roots.reverse(),fragment=document.createDocumentFragment();
   while(stack.length){
     const c=stack.pop();
     fragment.append(renderComment(c));
     const replies=children.get(c.id);
     if(replies)stack.push(...replies.sort((a,b)=>newest(b,a)));
   }
   if(!comments.length)fragment.append(el('p','empty-message','No comments yet.'));
   list.replaceChildren(fragment);
   older.hidden=!cursor;
 }
 async function loadPage(append=false){
   const result=await api('comments',{postId:post.id,focusId,...(append?{before:cursor}:{})});
   const byId=new Map((append?comments:[]).map(c=>[c.id,c]));
   for(const c of result.comments)byId.set(c.id,c);
   comments=[...byId.values()];
   cursor=result.nextBefore;
   draw();
 }
 older.onclick=()=>task(()=>loadPage(true));
 function openComments(){
   panel.hidden=false;
   toggle.setAttribute('aria-expanded','true');
   void task(async()=>{
     list.textContent='Loading…';older.hidden=true;
     try{await loadPage();}catch(e){list.replaceChildren();throw e;}
     if(!focusId||panel.hidden||!panel.isConnected)return;
     const target=list.querySelector('.linkedComment');
     if(!target)notice.textContent='This comment is no longer available.';
     const destination=target||notice;
     if(!target)notice.tabIndex=-1;
     destination.focus({preventScroll:true});
     destination.scrollIntoView({block:'center'});
   });
 }
 toggle.onclick=()=>{
   if(panel.hidden)return openComments();
   panel.hidden=true;
   toggle.setAttribute('aria-expanded','false');
 };
 if(focusId)openComments();
 form.onsubmit=e=>{
   e.preventDefault();
   void task(async()=>{
     if(!attachment&&!input.value.trim()){notice.textContent='Write a comment or add a photo or GIF.';return;}
     input.readOnly=true;
     try{
       const data={postId:post.id,body:input.value,...(reply?{replyTo:reply.id}:{})};
       if(attachment)notice.textContent='Uploading…';
       const sent=attachment?await request('/api/comment-upload','comment',{...data,...attachment}):await api('comment',data);
       clearMedia();notice.textContent='';
       input.value='';setReply(null);updateCount(1);
       await loadPage();
       const added=[...list.children].find(node=>node.dataset.commentId===sent.id);
       added?.scrollIntoView({block:'nearest'});
     }finally{input.readOnly=false;}
   });
 };
 // Temporarily lend the player the live thread, including any unsent reply or image.
 // Keep the feed's toggle and count in place and restore the original state on close.
 return function mountComments(container){
   const marker=document.createComment('clip comments');
   const wasHidden=panel.hidden;
   panel.replaceWith(marker);
   container.append(panel);
   if(wasHidden)openComments();
   return ()=>{
     panel.hidden=wasHidden;
     toggle.setAttribute('aria-expanded',String(!wasHidden));
     marker.replaceWith(panel);
   };
 };
}

const clipCards=new WeakMap();
let openingPlayer=false;
async function watchClip(article){
 if(openingPlayer||document.querySelector('.clipViewer'))return;
 openingPlayer=true;
 try{
  const {openPlayer}=await import('/clips-player.js');
  const cards=Array.from($('posts').children,x=>clipCards.get(x)).filter(Boolean);
  const selected=clipCards.get(article);
  const order={
   title:forYou?'For You':'Latest',
   observe:clipSession.observe,
   hidden:clipSession.dismissed,
   rank(list,previous){
    const byPost=new Map(list.map(x=>[x.p,x]));
    return clipSession.rank([...byPost.keys()],previous,clipContext).map(p=>byPost.get(p));
   },
   hasMore:()=>more,
   async more(){
    if(!more||busy)return [];
    const start=$('posts').children.length;
    await loadFeed(true);
    return Array.from($('posts').children).slice(start).map(x=>clipCards.get(x)).filter(Boolean);
   }
  };
  if(cards.includes(selected))await openPlayer(cards,selected,openClipUpload,order);
 }catch{setStatus('The full player could not open. Use the video controls below.')}
 finally{openingPlayer=false}
}
function listingDetails(p){
 const row=el('div','listingDetails');
 const price=el('strong','',new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(p.price_cents/100)+' USD');
 row.append(price,el('span','',p.sold?'Sold':p.featured?'Featured':'For sale'));
 if(p.mine){
  const toggle=btn(p.sold?'Relist':'Mark sold','secondary');
  toggle.onclick=async()=>{
   toggle.disabled=true;
   try{
    const result=await api('listing_status',{postId:p.id,sold:!p.sold});
    p.sold=result.sold;if(p.sold)p.featured=false;
    if(mode==='shop'&&!myListings&&p.sold){
     posts=posts.filter(item=>item.id!==p.id);
     row.closest('article').remove();
     if(!posts.length)void loadFeed();
    }else row.replaceWith(listingDetails(p));
   }catch(e){setStatus(e.message);toggle.disabled=false;}
  };
  row.append(toggle);
 }else if(!p.sold){
  row.append(p.can_message?privateLink(p.username,'Message seller'):el('small','','Messages closed'));
 }
 if(mode==='shop'&&!p.sold&&p.audience==='public'&&me.is_moderator&&me.red_verified){
  const feature=btn(p.featured?'End feature':'Feature for 7 days','secondary');
  feature.onclick=async()=>{
   feature.disabled=true;
   try{
    const result=await api('feature_listing',{postId:p.id,active:!p.featured});
    p.featured=result.featured;
    row.replaceWith(listingDetails(p));
   }catch(e){setStatus(e.message);feature.disabled=false;}
  };
  row.append(feature);
 }
 return row;
}
function renderPost(p){
 const article=el('article','card post'+(p.has_clip?' clipPost':'')),head=el('div','postTop'),meta=el('div','meta');
 const nameRow=el('span','nameRow');nameRow.append(profileLink(p.username,p.display_name||p.username));addBadge(nameRow,p.red_verified,p.verification);meta.append(nameRow,el('small','','@'+p.username+' · '+displayTime(p.created_at)));head.append(avatar(p.username,p.avatar_version),meta);
 if(!p.removed&&p.audience&&(p.mine||p.audience!=='public')){
  const label=p.audience==='followers'?'Followers only':audienceLabels[p.audience];
  meta.append(el('small','postAudienceLabel',label));
 }
 if(p.mine){const remove=btn('Delete','quiet');remove.onclick=async()=>{if(!confirm('Delete this post and its replies?'))return;remove.disabled=true;try{await api('delete',{postId:p.id});posts=posts.filter(x=>x.id!==p.id);article.remove();if(!posts.length)render();if(mode==='profile')void loadProfile();}catch(e){setStatus(e.message);}finally{remove.disabled=false;}};head.append(remove);}
 if(p.removed){article.append(head,el('p','postText removedNotice','This content has been removed by BaaiChat moderation.'));return article;}
 const actions=el('div','postActions'),like=btn(''),heart=el('span','heart'),count=el('span'),comment=btn(''),panel=el('section','comments');panel.hidden=true;let likes=p.likes,liked=p.liked,commentCount=p.comments;
 const updateLike=()=>{heart.textContent=liked?'♥':'♡';count.textContent=String(likes);like.setAttribute('aria-label',(liked?'Unlike':'Like')+' post, '+likes+' likes');like.classList.toggle('liked',liked);like.setAttribute('aria-pressed',String(liked));};like.append(heart,count);updateLike();
 like.onclick=async()=>{if(like.disabled)return;like.disabled=true;try{const r=await api('like',{postId:p.id,active:!liked});liked=p.liked=r.liked;likes=p.likes=r.likes;updateLike();}catch(e){setStatus(e.message);}finally{like.disabled=false;}};
 const commentIcon=el('i','toolIcon commentIcon');commentIcon.setAttribute('aria-hidden','true');const commentNumber=el('span');comment.append(commentIcon,commentNumber);const updateComments=()=>{commentNumber.textContent=String(commentCount);comment.setAttribute('aria-label','Comments, '+commentCount);};updateComments();comment.setAttribute('aria-expanded','false');
 const mountComments=attachComments(p,panel,comment,delta=>{
   commentCount=p.comments=Math.max(0,commentCount+delta);
   updateComments();
 });
 const save=btn('');const saveIcon=el('i','toolIcon saveIcon');saveIcon.setAttribute('aria-hidden','true');save.append(saveIcon);const updateSave=()=>{save.setAttribute('aria-label',p.saved?'Remove from saved posts':'Save post');save.title=p.saved?'Remove from saved posts':'Save post';save.classList.toggle('saved',!!p.saved);save.setAttribute('aria-pressed',String(!!p.saved));};updateSave();
 save.onclick=async()=>{if(save.disabled)return;save.disabled=true;try{const r=await api('save',{postId:p.id,active:!p.saved});p.saved=r.saved;updateSave();if(mode==='saved'&&!p.saved){posts=posts.filter(x=>x.id!==p.id);article.remove();if(!posts.length)render();}}catch(e){setStatus(e.message);}finally{save.disabled=false;}};
 actions.append(comment,like,save);if(!p.mine){if(!p.price_cents)actions.append(privateLink(p.username));const report=btn('Report','action reportAction');report.onclick=()=>openReport(p.id);actions.append(report);}article.append(head);if(p.price_cents)article.append(listingDetails(p));if(p.body)article.append(postTextWithTags(p.body));if(p.has_photo){
 const link=el('a','postMedia');link.href='/post-photo?id='+encodeURIComponent(p.id);link.target='_blank';link.rel='noopener';link.setAttribute('aria-label','Open photo in full size');
 const image=el('img','postImage');image.src=link.href;image.alt=p.photo_alt||'Photo shared by @'+p.username;image.loading='lazy';image.decoding='async';image.onerror=()=>{link.replaceChildren(el('span','photoUnavailable','Photo unavailable'));link.removeAttribute('href');};link.append(image);article.append(link);
 }
 if(p.has_clip){
  const inline=mode==='clips',media=inline?el('div','clipMedia'):el('a','clipMedia clipPreviewLink');
  const video=el('video','clipVideo');
  video.playsInline=true;video.preload='none';video.muted=true;
  media.append(video);article.insertBefore(media,article.children[1]||null);
  if(inline){
   if(forYou)video.leaveClip=clipSession.observe(video,p,()=>video.inView&&!openingPlayer&&!document.querySelector('.clipViewer'));
   video.controls=true;video.loop=true;video.src='/clip-video?id='+encodeURIComponent(p.id);
   video.setAttribute('aria-label','B-Clip by @'+p.username);
   video.addEventListener('play',()=>{for(const other of document.querySelectorAll('.clipVideo'))if(other!==video)other.pause();});
   video.addEventListener('error',()=>{if(media.querySelector('.clipError'))return;const problem=el('div','clipError');problem.append(el('span','','Could not play this video.'),el('small','','Check your connection or try another browser.'));const retry=btn('Retry playback','clipRetry');retry.onclick=()=>{problem.remove();video.load();video.play().catch(()=>{});};problem.append(retry);media.append(problem);});
   video.addEventListener('playing',()=>media.querySelector('.clipError')?.remove());
  }else{
   media.href=clipHref(p.id);
   media.setAttribute('aria-label','Watch @'+p.username+' in B-Clips, '+p.clip_seconds+' seconds');
   video.setAttribute('aria-hidden','true');
   video.src='/clip-video?id='+encodeURIComponent(p.id)+'#t=0.1';
   const play=el('span','clipPlayMark');play.setAttribute('aria-hidden','true');media.append(play);
   if(previewObserver)previewObserver.observe(video);else video.preload='metadata';
  }
  const tag=el('span','clipTag','B-CLIP · '+p.clip_seconds+'s');head.append(tag);
  const share=btn('Share','action');share.onclick=async()=>{const url=location.origin+clipHref(p.id);try{if(navigator.share){await navigator.share({title:'B-Clip by @'+p.username,url});}else{await navigator.clipboard.writeText(url);share.textContent='Copied';setTimeout(()=>{share.textContent='Share';},1800);}}catch(e){if(e.name!=='AbortError')window.prompt('Copy this link',url);}};actions.append(share);
  if(!p.mine){const follow=btn(p.followed?'Following':'Follow','clipFollow');follow.onclick=async()=>{follow.disabled=true;try{const active=!p.followed;const r=await api('follow',{username:p.username,active});for(const item of posts)if(item.username===p.username)item.followed=r.followed;p.followed=r.followed;for(const x of document.querySelectorAll('.clipFollow'))if(x.dataset.username===p.username)x.textContent=r.followed?'Following':r.requested?'Requested':'Follow';}catch(e){setStatus(e.message);}finally{follow.disabled=false;}};follow.dataset.username=p.username;head.append(follow);}
  if(mode==='clips'){
   const launch=btn('▶ Watch · '+p.clip_seconds+'s','clipWatch');
   launch.setAttribute('aria-label','Open B-Clips player for @'+p.username);
   launch.onclick=()=>watchClip(article);
   tag.replaceWith(launch);
   const hide=forYou&&!p.mine?clipFeedback(article,media,video,p):null;
   clipCards.set(article,{p,article,video,hide,like,comment,mountComments,save,share,follow:head.querySelector('.clipFollow')});
   clipObserver?.observe(media);}
 }
 article.append(actions,panel);return article;
}
// Separate destructive actions from the follow and message controls.
const profileMore=$('profileMore');
if(mode==='profile'){
  const closeOptions=()=>{profileMore.open=false;profileMore.querySelector('summary').focus({preventScroll:true});};
  document.addEventListener('click',e=>{if(!profileMore.contains(e.target))profileMore.open=false;});
  document.addEventListener('focusin',e=>{if(!profileMore.contains(e.target))profileMore.open=false;});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&profileMore.open)closeOptions();});
  $('blockProfile').onclick=async()=>{
    if(!profile||profile.mine||$('blockProfile').disabled)return;
    const username=profile.username;
    closeOptions();
    if(!confirm('Block @'+username+'? This removes both follow connections.'))return;
    $('blockProfile').disabled=true;
    try{await privacyApi('block',{username});location.href='/feed?view=privacy';}
    catch(e){setStatus(e.message);$('blockProfile').disabled=false;}
  };
}
// Only request a list when opened. Ignore responses from a closed or replaced dialog.
let connectionRequest=0;
const connectionDialog=$('connectionsDialog');
$('closeConnections').onclick=()=>connectionDialog.close();
connectionDialog.onclose=()=>{
 connectionRequest++;
 $('connectionsList').replaceChildren();
 $('moreConnections').onclick=null;
};
function openConnections(name,label){
 const list=$('connectionsList'),status=$('connectionsStatus'),more=$('moreConnections');
 const request=++connectionRequest;
 let after=null,loading=false;
 $('connectionsTitle').textContent=label;
 $('connectionsOwner').textContent='@'+name;
 list.replaceChildren();
 more.hidden=true;
 connectionDialog.showModal();
 list.parentElement.scrollTop=0;
 async function loadPage(){
  if(loading||!connectionDialog.open||request!==connectionRequest)return;
  loading=true;more.disabled=true;status.textContent='Loading…';
  try{
   const data=await api('connections',{username:name,list:label.toLowerCase(),after});
   if(request!==connectionRequest||!connectionDialog.open)return;
   let first;
   for(const person of data.people){
    const row=el('li'),link=profileLink(person.username,'','connectionPerson');
    const text=el('span','connectionText'),nameLine=el('span','connectionName');
    nameLine.append(el('strong','',person.display_name));
    const kind=badgeKind(person.red_verified,person.verification);
    if(kind)nameLine.append(redBadge(kind,false));
    text.append(nameLine,el('small','','@'+person.username));
    link.append(avatar(person.username,person.avatar_version,false),text);
    row.append(link);list.append(row);
    first??=link;
   }
   if(after&&first)first.focus({preventScroll:true});
   after=data.people.at(-1)?.username??after;
   status.textContent=list.childElementCount?'':label==='Following'?'@'+name+' isn’t following anyone yet.':'No followers yet.';
   more.textContent='Load more';more.hidden=!data.more;
  }catch(e){
   if(request!==connectionRequest||!connectionDialog.open)return;
   list.replaceChildren();after=null;status.textContent=e.message;
   more.hidden=false;more.textContent='Try again';
  }finally{loading=false;if(request===connectionRequest)more.disabled=false;}
 }
 more.onclick=loadPage;
 void loadPage();
}
const compactCount=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
const accountDetails=$('accountDetails');
$('closeDetails').onclick=()=>accountDetails.close();
accountDetails.addEventListener('click',e=>{
 if(e.target!==accountDetails)return;
 const rect=accountDetails.getBoundingClientRect();
 if(e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom)accountDetails.close();
});
function openAccountDetails(){
 if(!profile||accountDetails.open)return;
 renderAvatar($('aboutAvatar'),profile.username,profile.avatar_version);
 $('aboutUsername').textContent=profile.username;
 $('aboutJoined').textContent=profile.joined_month||'Unavailable';
 $('aboutVerifiedRow').hidden=!(profile.red_verified||profile.verification);
 $('aboutVerified').textContent=profile.verified_month||'Date unavailable';
 $('aboutCountryRow').hidden=!profile.based_in;
 $('aboutCountry').textContent=profile.based_in||'';
 accountDetails.showModal();
}
async function loadProfile(){
 try{
  const result=await api('profile',{username:profileUser});profile=result.profile;void loadHighlights();
  $('profileCard').hidden=false;renderAvatar(linkAvatar($('profileAvatar'),profile.username),profile.username,profile.avatar_version);
  const handle=btn(profile.username,'profileUsername');
  handle.setAttribute('aria-haspopup','dialog');
  handle.setAttribute('aria-controls','accountDetails');
  handle.title='About this account';
  handle.onclick=openAccountDetails;
  handle.id='profileHandle';
  $('pageTitle').replaceChildren(handle);
  addBadge($('pageTitle'),profile.red_verified,profile.verification);
  document.title=handle.textContent+' · BaaiChat';
  $('profileName').textContent=profile.display_name;
  $('profileBio').textContent=profile.bio;
  const stats=$('profileStats');
  stats.replaceChildren();
  for(const [count,label] of [[profile.posts,'Posts'],[profile.followers,'Followers'],[profile.following,'Following']]){
    const canOpen=profile.can_view&&label!=='Posts';
    const stat=canOpen?btn('','connectionStat'):el('span'),value=count??'—';
    if(canOpen){
      stat.setAttribute('aria-haspopup','dialog');
      stat.setAttribute('aria-label',label+', '+count);
      stat.onclick=()=>openConnections(profile.username,label);
    }
    stat.title=value+' '+label;
    stat.append(el('strong','',value>=10000?compactCount.format(value):value),document.createTextNode(label));
    stats.append(stat);
  }
  profileMore.hidden=profile.mine;
  profileMore.open=false;
  const actions=$('profileActions');
  actions.replaceChildren();
  if(profile.mine){
    const edit=btn('Edit profile','profileEditButton');
    edit.onclick=()=>{
      $('profileEdit').hidden=false;
      $('displayName').value=profile.display_name;
      $('bio').value=profile.bio;
      resetPicture();
      $('displayName').focus({preventScroll:true});
      $('profileEdit').scrollIntoView({block:'start'});
    };
    const ver=el('a','secondary profilePrivacyLink','Verification');
    ver.href='/feed?view=verification';
    const settings=el('a','secondary profilePrivacyLink','Privacy & safety');
    settings.href='/feed?view=privacy';
    actions.append(edit,ver,settings);
  }else{
    const follow=btn(profile.followed?'Following':profile.requested?'Requested':profile.private_profile?'Request follow':'Follow',profile.followed||profile.requested?'secondary':'');follow.setAttribute('aria-pressed',String(profile.followed));
    follow.onclick=async()=>{follow.disabled=true;try{await api('follow',{username:profile.username,active:!profile.followed&&!profile.requested});await loadProfile();await loadFeed();}catch(e){setStatus(e.message);}finally{follow.disabled=false;}};
    actions.append(follow,privateLink(profile.username));
    if(profile.private_profile&&!profile.can_view){$('profileBio').textContent='Private account · Request to follow to see posts, clips and stories.';}
  }
 }catch(e){setStatus(e.message);}
}
$('cancelEdit').onclick=()=>{resetPicture();$('profileEdit').hidden=true;document.querySelector('.profileEditButton')?.focus();};
$('profileEdit').onsubmit=async e=>{e.preventDefault();const button=e.submitter;if(button?.disabled||imageBusy)return;if(button)button.disabled=true;$('picture').disabled=$('removePicture').disabled=$('cancelEdit').disabled=true;try{await api('edit_profile',{displayName:$('displayName').value,bio:$('bio').value,...(avatarDraft!==undefined?{avatar:avatarDraft}:{})});$('profileEdit').hidden=true;await loadProfile();resetPicture();await loadMyAvatar();await loadFeed();}catch(e){setStatus(e.message);}finally{if(button)button.disabled=false;$('picture').disabled=$('cancelEdit').disabled=false;$('removePicture').disabled=avatarDraft===null||avatarDraft===undefined&&!profile?.avatar_version;}};
// Request a still frame only as a linked preview approaches the viewport.
const previewObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
 for(const {target,isIntersecting} of entries){
  if(!isIntersecting)continue;
  previewObserver.unobserve(target);
  target.preload='metadata';
 }
},{rootMargin:'200px 0px'}):null;
// Only the visible clip plays. Native controls allow pause, sound, seeking and fullscreen.
const clipObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
 for(const entry of entries){const v=entry.target.querySelector('video');if(!v)continue;
  const visible=entry.isIntersecting&&entry.intersectionRatio>=.65;
  if(!visible&&v.inView&&!openingPlayer&&!document.querySelector('.clipViewer'))v.leaveClip?.();
  v.inView=visible;
  if(visible&&!openingPlayer&&!document.body.classList.contains('openingClips')&&!document.hidden&&!document.querySelector('.clipViewer')){v.play().catch(()=>{});}else v.pause();}
},{threshold:[0,.65]}):null;
document.addEventListener('visibilitychange',()=>{if(document.hidden)for(const v of document.querySelectorAll('.clipVideo'))v.pause();});
// B-Clips studio: selection, validation and upload are separate, visible states.
// The server verifies container metadata even when a browser cannot render a preview.
let clipPreviewUrl='',clipReady=false,clipUploading=false,clipTask=0,clipDraft=null,clipTimer=null;
const clipLimit=15000000;
const clipSize=n=>n<1000000?Math.max(1,Math.ceil(n/1000))+' KB':(n/1000000).toFixed(2)+' MB';
const clipType=file=>{const n=file.name.toLowerCase();if(n.endsWith('.webm')||file.type==='video/webm')return 'video/webm';if(n.endsWith('.mov')||file.type==='video/quicktime')return 'video/quicktime';if(/\.(mp4|m4v)$/.test(n)||file.type==='video/mp4')return 'video/mp4';return ''};
function clipStatus(state,message){const box=$('clipUploadStatus');box.dataset.state=state;box.textContent=message;}
function clipControls(enabled){
 $('publishClip').disabled=!enabled||clipUploading;
 $('clipFile').disabled=$('changeClip').disabled=$('cancelClip').disabled=$('closeClip').disabled=$('clipCaption').disabled=$('clipAudience').disabled=clipUploading;
}
function resetClip(){
 clipTask++;clearTimeout(clipTimer);clipDraft=null;clipReady=false;
 $('clipFile').value='';$('clipCaption').value='';$('clipCounter').textContent='0/300';$('clipProgress').hidden=true;
 $('clipSelected').hidden=true;$('clipPickLabel').hidden=false;$('clipPreviewFallback').hidden=true;
 const v=$('clipPreview');v.onloadedmetadata=v.onerror=null;v.pause();v.removeAttribute('src');v.load();v.hidden=true;
 if(clipPreviewUrl)URL.revokeObjectURL(clipPreviewUrl);clipPreviewUrl='';
 clipStatus('empty','Choose a video to enable publishing.');clipControls(false);
}
let storageRequest=0,clipRemaining=null;
async function openClipUpload(file=null,caption=''){
 for(const v of document.querySelectorAll('.clipVideo'))v.pause();
 resetClip();
 $('clipAudience').value=$('postAudience').value;
 const storage=$('clipStorage'),requestId=++storageRequest;
 clipRemaining=null;storage.hidden=true;
 $('clipUploadDialog').showModal();
 if(file){
  $('clipCaption').value=caption;
  $('clipCounter').textContent=caption.length+'/300';
  void selectClip(file);
 }
 try{
  const {used,limit}=await api('clip_storage');
  if(requestId!==storageRequest||!Number.isFinite(used)||!Number.isFinite(limit))return;
  const left=Math.max(0,limit-used);
  clipRemaining=left;
  const remaining=left>0&&left<10000?'<0.01':Math.floor(left/10000)/100;
  storage.textContent=remaining+' MB of '+limit/1000000+' MB available';
  storage.hidden=false;
 }catch{} // The upload endpoint enforces storage limits even if this hint is unavailable.
}
$('uploadClip').onclick=()=>openClipUpload();
$('cancelClip').onclick=$('closeClip').onclick=()=>{if(!clipUploading)$('clipUploadDialog').close();};
$('changeClip').onclick=()=>{if(!clipUploading){$('clipFile').value='';$('clipFile').click();}};
$('clipUploadDialog').addEventListener('cancel',e=>{if(clipUploading)e.preventDefault();});
$('clipUploadDialog').addEventListener('close',resetClip);
$('clipCaption').oninput=()=>{$('clipCounter').textContent=$('clipCaption').value.length+'/300';};
function fitsClipStorage(file){
 if(clipRemaining===null||file.size<=clipRemaining)return true;
 clipStatus('error','This video needs more space than you have left. Choose a smaller video or delete an old B-Clip.');
 return false;
}
async function selectClip(file){
 if(!file||clipUploading)return;
 const task=++clipTask,v=$('clipPreview'),type=clipType(file);clipDraft=null;clipReady=false;clipControls(false);clearTimeout(clipTimer);
 v.onloadedmetadata=v.onerror=null;v.pause();v.removeAttribute('src');v.load();v.hidden=true;$('clipPreviewFallback').hidden=true;
 if(clipPreviewUrl)URL.revokeObjectURL(clipPreviewUrl);clipPreviewUrl='';
 $('clipSelected').hidden=true;$('clipPickLabel').hidden=false;
 if(!type){clipStatus('error','Unsupported file. Choose an MP4, MOV or WebM video.');return;}
 if(file.size>clipLimit){clipStatus('error','This video is too large. Choose a smaller file (15 MB maximum).');return;}
 if(!fitsClipStorage(file))return;
 if(file.size<128){clipStatus('error','This video file is empty or damaged. Choose another file.');return;}
 clipStatus('checking','Checking video format and duration…');
 try{
  const bytes=new Uint8Array(await file.slice(0,64).arrayBuffer());
  if(task!==clipTask||!$('clipUploadDialog').open)return;
  const webm=bytes[0]===26&&bytes[1]===69&&bytes[2]===223&&bytes[3]===163;
  const mp4=String.fromCharCode(...bytes.slice(4,8))==='ftyp'||['free','wide','moov','mdat'].includes(String.fromCharCode(...bytes.slice(4,8)));
  if(type==='video/webm'?!webm:!mp4)throw Error('The video format does not match its file type. Export a regular video.');
  clipDraft={file,type,uploadId:crypto.randomUUID()};
  $('clipPickLabel').hidden=true;$('clipSelected').hidden=false;
  $('clipFileName').textContent=file.name;$('clipFileDetails').textContent=clipSize(file.size)+' · '+(type==='video/quicktime'?'MOV':type.split('/')[1].toUpperCase());
  let settled=false;
  const fallback=()=>{
   if(task!==clipTask||settled)return;settled=true;clearTimeout(clipTimer);
   v.hidden=true;$('clipPreviewFallback').hidden=false;clipReady=true;clipControls(true);
   clipStatus('warning','Preview unavailable on this device. You can still publish; the server checks format and duration.');
  };
  v.onloadedmetadata=()=>{
   if(task!==clipTask||settled)return;
   if(!v.videoWidth||!Number.isFinite(v.duration)||v.duration<=0){fallback();return;}
   settled=true;clearTimeout(clipTimer);
   if(v.duration>60){clipReady=false;clipControls(false);v.hidden=false;clipStatus('error','This video is '+Math.ceil(v.duration)+' seconds long. Trim to 60 seconds.');return;}
   clipReady=true;v.hidden=false;$('clipPreviewFallback').hidden=true;clipControls(true);
   $('clipFileDetails').textContent=Math.ceil(v.duration)+' sec · '+clipSize(file.size)+' · '+v.videoWidth+' × '+v.videoHeight;
   clipStatus('ready','Ready to publish.');
  };
  v.onerror=fallback;clipTimer=setTimeout(fallback,4000);
  clipPreviewUrl=URL.createObjectURL(file);v.src=clipPreviewUrl;v.load();
 }catch(e){if(task===clipTask){clipDraft=null;clipReady=false;clipControls(false);clipStatus('error',e.message||'Unable to read this video.');}}
}
$('clipFile').onchange=()=>{void selectClip($('clipFile').files?.[0]);};
const clipDrop=$('clipDrop');
for(const event of ['dragenter','dragover'])clipDrop.addEventListener(event,e=>{e.preventDefault();if(!clipUploading)clipDrop.classList.add('dragging');});
for(const event of ['dragleave','drop'])clipDrop.addEventListener(event,e=>{e.preventDefault();clipDrop.classList.remove('dragging');if(event==='drop'&&!clipUploading)void selectClip(e.dataTransfer?.files?.[0]);});
function uploadClipProgress(draft,caption){
 return new Promise((resolve,reject)=>{
  const xhr=new XMLHttpRequest();xhr.open('POST','/api/clip-upload');xhr.timeout=330000;
  xhr.setRequestHeader('Content-Type',draft.type);xhr.setRequestHeader('X-Clip-Caption',encodeURIComponent(caption));xhr.setRequestHeader('X-Clip-Upload-ID',draft.uploadId);
  xhr.setRequestHeader('X-Post-Audience',$('clipAudience').value);
  xhr.upload.onprogress=e=>{if(e.lengthComputable){const percent=Math.min(100,Math.round(100*e.loaded/e.total));$('clipProgressBar').value=percent;$('clipProgressText').textContent=percent===100?'Checking and publishing…':'Uploading '+percent+'%';}};
  xhr.onload=()=>{let j;try{j=JSON.parse(xhr.responseText);}catch{}if(xhr.status>=200&&xhr.status<300&&j?.id)resolve(j);else reject(Error(j?.error||(xhr.status===413?'Video exceeds the server upload limit.':xhr.status===401?'Sign in again to publish.':'Upload failed. Please try again.')));};
  xhr.onerror=()=>reject(Error('Network interrupted. Check your connection and retry.'));
  xhr.ontimeout=()=>reject(Error('Upload timed out. Retry when the connection is stable.'));
  xhr.send(draft.file);
 });
}
$('clipForm').onsubmit=async e=>{
 e.preventDefault();if(!clipReady||!clipDraft||clipUploading||!fitsClipStorage(clipDraft.file))return;
 clipUploading=true;clipControls(false);$('clipProgress').hidden=false;$('clipProgressBar').value=0;$('clipProgressText').textContent='Starting upload…';clipStatus('checking','Keep this window open while publishing.');
 try{
  const result=await uploadClipProgress(clipDraft,$('clipCaption').value.trim());
  clipStatus('ready','B-Clip published.');location.assign('/feed?view=clips&published='+encodeURIComponent(result.id));
 }catch(e){clipUploading=false;clipControls(clipReady);$('clipProgress').hidden=true;clipStatus('error',e.message);}
};
// Stories: expiry-aware gallery and viewer; media never appears in the main post feed.
let storyRows=[],storyQueue=[],storyIndex=0,storyBusy=false,storyClock=0,storyElapsed=0,storyLast=0,storyPaused=false,storyLoaded=false,storySession=0;
const storyCurrent=()=>storyQueue[storyIndex];
let highlightRequest=0;
async function loadHighlights(){
 const requestId=++highlightRequest,section=$('profileHighlights'),rail=$('highlightRail');
 section.hidden=true;rail.replaceChildren();
 try{
  const {stories}=await storyApi('highlights',{username:profile.username});
  if(requestId!==highlightRequest)return;
  stories.forEach((s,i)=>{
   const label=s.caption||new Date(s.created_at).toLocaleDateString(undefined,{month:'short',day:'numeric'});
   const button=btn('','highlightTile'),photo=s.kind==='image/jpeg',media=el(photo?'img':'video');
   button.setAttribute('aria-label','View Highlight: '+label);
   if(photo){media.alt='';media.loading='lazy';}
   else{media.muted=true;media.playsInline=true;media.preload='metadata';}
   media.src='/story-media?id='+encodeURIComponent(s.id)+(photo?'':'#t=0.1');
   button.append(media,el('span','',label));button.onclick=()=>openStory(stories,i);rail.append(button);
  });
  section.hidden=!stories.length;
 }catch{if(requestId===highlightRequest)section.hidden=true;}
}
const liveStory=s=>s.is_highlight||new Date(s.expires_at).getTime()>Date.now();
function renderStories(){
 const rail=$('storyTiles');rail.replaceChildren();let groups=new Map();
 for(const s of storyRows.filter(liveStory)){if(!groups.has(s.username))groups.set(s.username,[]);groups.get(s.username).push(s);}
 for(const rows of groups.values()){
  rows.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at));const s=rows.at(-1),tile=btn('','storyTile'),ring=el('span','storyRing'+(rows.every(x=>x.seen||x.mine)?' seen':''));
  ring.append(avatar(s.username,s.avatar_version,false));const label=el('span','storyLabel',s.mine?'My stories':s.display_name);tile.append(ring,label);tile.title='View stories by '+s.username;
  {const kind=badgeKind(s.red_verified,s.verification);if(kind)label.append(redBadge(kind,false));}
  tile.onclick=()=>openStory(rows);rail.append(tile);
 }
}
async function loadStories(){if(storyBusy||!me)return;storyBusy=true;try{const r=await storyApi('list');storyRows=r.stories;renderStories();$('storyShelfStatus').textContent='';}catch(e){$('storyShelfStatus').textContent=e.message;}finally{storyBusy=false;}}
$('refreshStories').onclick=loadStories;
setInterval(()=>{if(me&&!$('storyShelf').hidden&&!document.hidden)void loadStories();},60000);
function stopStoryMedia(){clearInterval(storyClock);storyClock=0;const v=$('storyStage').querySelector('video');if(v){v.pause();v.removeAttribute('src');v.load();}$('storyStage').replaceChildren();}
function closeStory(){if($('storyViewer').open)$('storyViewer').close();}
function openStory(rows,start=0){
 for(const v of document.querySelectorAll('.clipVideo'))v.pause();
 const ordered=rows[0].is_highlight?[]:storyRows.filter(x=>liveStory(x)&&x.username!==rows[0].username),groups=new Map();for(const x of ordered){if(!groups.has(x.username))groups.set(x.username,[]);groups.get(x.username).push(x);}
 storyQueue=[...rows,...[...groups.values()].flatMap(x=>x.sort((a,b)=>new Date(a.created_at)-new Date(b.created_at)))];storyIndex=start;
 if(!$('storyViewer').open)$('storyViewer').showModal();showStory();
}
function moveStory(delta){storyIndex+=delta;if(storyIndex<0)storyIndex=0;if(storyIndex>=storyQueue.length){closeStory();return;}showStory();}
function toggleStoryPause(pause=!storyPaused){storyPaused=pause;$('storyPause').textContent=pause?'▶':'Ⅱ';$('storyPause').setAttribute('aria-label',pause?'Resume story':'Pause story');const v=$('storyStage').querySelector('video');if(v){if(pause)v.pause();else v.play().catch(()=>{});}storyLast=performance.now();}
const storyEmotions={heart:['❤️','Love'],laugh:['😂','Laugh'],wow:['😮','Wow'],fire:['🔥','Fire'],clap:['👏','Applause']};
const reactionBar=el('div','storyReactions');
reactionBar.setAttribute('role','group');
reactionBar.setAttribute('aria-label','React privately to this story');
$('storyText').after(reactionBar);
const reactionHint=el('small','storyReactionHint');
reactionHint.setAttribute('role','status');
const reactionButtons=Object.entries(storyEmotions).map(([key,[emoji,label]])=>{
 const button=btn(emoji,'storyReaction');
 button.dataset.reaction=key;
 button.title=label;
 button.setAttribute('aria-label',label);
 button.onclick=async()=>{
   const story=storyCurrent();
   if(!storyLoaded||!story||story.mine||story.removed||story.sendingReaction)return;
   const reaction=story.my_reaction===key?null:key;
   story.sendingReaction=true;
   updateReactionBar(story);
   try{
     const result=await storyApi('react',{id:story.id,reaction});
     story.my_reaction=result.reaction;
     const cached=storyRows.find(x=>x.id===story.id);
     if(cached)cached.my_reaction=result.reaction;
   }catch(e){if(storyCurrent()===story)$('storyViewerStatus').textContent=e.message;}
   finally{
     story.sendingReaction=false;
     if(storyCurrent()===story&&$('storyViewer').open)updateReactionBar(story);
   }
 };
 reactionBar.append(button);
 return button;
});
reactionBar.append(reactionHint);
function updateReactionBar(story){
 reactionBar.hidden=story.is_highlight||story.mine||story.removed||!storyLoaded;
 $('storyReply').hidden=reactionBar.hidden||!story.can_reply;
 $('storyReply').disabled=!story.reply_ready;
 $('storyReply').textContent=story.reply_ready?'Reply privately':'Creator hasn’t enabled Messages yet';
 if(reactionBar.hidden)return;
 for(const button of reactionButtons){
   button.disabled=!!story.sendingReaction;
   button.setAttribute('aria-pressed',String(story.my_reaction===button.dataset.reaction));
 }
 reactionHint.textContent=story.sendingReaction?'Saving…':story.my_reaction?'Reaction sent · Tap again to remove':'Only the creator can see your reaction';
}
const replyDialog=$('storyReplyDialog'),replyField=$('storyReplyBody'),replyButton=$('storyReply');
let replyTarget=null,replySending=false,resumeAfterReply=false;
const storyDrafts=new Map();
let senderIdentity;
async function storyIdentity(){
 if(!senderIdentity){
   senderIdentity=(async()=>{
     const key=await BaaiCrypto.identity(me.id);
     const devices=await request('/api/messages','key_register',{key:key.publicKey});
     return {...key,primary:devices.primary,linked:devices.linked};
   })();
 }
 try{return await senderIdentity;}catch(error){senderIdentity=null;throw error;}
}
replyButton.onclick=()=>{
 const story=storyCurrent();
 if(!story?.can_reply||story.mine||story.removed||!storyLoaded||!liveStory(story))return;
 resumeAfterReply=!storyPaused;
 toggleStoryPause(true);
 replyTarget=story;
 $('storyReplyTitle').textContent='Reply to @'+story.username;
 $('storyReplyError').textContent='';
 replyField.value=storyDrafts.get(story.id)||'';
 replyDialog.showModal();
 replyField.focus();
};
$('storyReplyCancel').onclick=()=>replyDialog.close();
replyDialog.oncancel=e=>{if(replySending)e.preventDefault();};
replyDialog.onclose=()=>{
 const story=replyTarget;
 replyTarget=null;
 if(!story)return;
 if(replyField.value&&liveStory(story))storyDrafts.set(story.id,replyField.value);
 else storyDrafts.delete(story.id);
 replyField.value='';
 if(resumeAfterReply&&storyCurrent()===story&&$('storyViewer').open&&!document.hidden)toggleStoryPause(false);
};
$('storyReplyForm').onsubmit=async e=>{
 e.preventDefault();
 const story=replyTarget,body=replyField.value.trim();
 if(!story||replySending)return;
 const error=$('storyReplyError'),submit=$('storyReplySend');
 if(!body){error.textContent='Write a reply first.';return;}
 replySending=replyField.readOnly=submit.disabled=$('storyReplyCancel').disabled=true;
 error.textContent='';submit.textContent='Sending…';
 try{
   if(!liveStory(story))throw Error('This story has expired.');
   if(!globalThis.BaaiCrypto||!crypto.subtle)throw Error('Encrypted messaging is unavailable in this browser.');
   const {contact}=await request('/api/messages','find',{username:story.username});
   if(!contact.message_key)throw Error('This creator needs to open Messages before they can receive a reply.');
   const own=await storyIdentity();
   own.linked=contact.senderLinked||own.linked;
   const peer=await BaaiCrypto.contact(me.id,own,{id:contact.id,key:contact.message_key,linked:contact.linked});
   const stamp=displayTime(story.created_at);
   const encrypted=await BaaiCrypto.deliver(own,peer,me.id,peer.id,{type:'text',text:'Story reply · @'+story.username+' · '+stamp+'\n'+body});
   await request('/api/messages','send',{username:story.username,storyId:story.id,encrypted,
     senderId:me.id,recipientId:peer.id,senderKey:own.publicKey,recipientKey:peer.pinnedKey});
   replyField.value='';
   replyDialog.close();
   if(storyCurrent()===story){
     $('storyViewerStatus').replaceChildren(document.createTextNode('Reply sent · '),privateLink(story.username,'Open chat'));
   }
 }catch(err){error.textContent=err.message||'Unable to send. Try again.';}
 finally{
   replySending=replyField.readOnly=submit.disabled=$('storyReplyCancel').disabled=false;
   submit.textContent='Send';
 }
};

function showStory(){
 stopStoryMedia();const session=++storySession,s=storyCurrent();if(!s){closeStory();return;}if(!liveStory(s)){moveStory(1);return;}
 storyPaused=false;storyElapsed=0;storyLast=performance.now();storyLoaded=false;updateReactionBar(s);$('storyViewers').setAttribute('aria-expanded','false');$('storyPause').textContent='Ⅱ';$('storyPause').setAttribute('aria-label','Pause story');
 $('storyViewerStatus').textContent='';$('storyViewerList').hidden=true;$('storyViewerList').replaceChildren();$('storyText').textContent=s.caption;$('storyAge').textContent=s.is_highlight?'Highlight':'Expires '+new Date(s.expires_at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
 $('highlightStory').hidden=!s.mine||s.removed;
 $('highlightStory').textContent=s.highlighted?'Remove highlight':'Highlight';
 $('storyDelete').hidden=!s.mine||s.is_highlight;$('storyViewers').hidden=s.is_highlight||!s.mine||s.removed;$('storyViewers').textContent=(s.views??0)+(s.views===1?' view':' views');$('storyReport').hidden=s.mine||s.removed;$('storyPrev').disabled=storyIndex===0;
 const author=$('storyAuthor'),label=el('span','storyAuthorName',s.display_name);author.replaceChildren(avatar(s.username,s.avatar_version),label);{const kind=badgeKind(s.red_verified,s.verification);if(kind)label.append(redBadge(kind));}
 const progress=$('storyProgress');progress.replaceChildren();const group=storyQueue.filter(x=>x.username===s.username),segmentIndex=group.findIndex(x=>x.id===s.id);let meter;
 for(let i=0;i<group.length;i++){const p=el('progress');p.max=1;p.value=i<segmentIndex?1:0;p.setAttribute('aria-label','Story '+(i+1)+' of '+group.length);progress.append(p);if(i===segmentIndex)meter=p;}
 function loaded(){if(session!==storySession||!$('storyViewer').open||storyLoaded)return;storyLoaded=true;updateReactionBar(s);storyLast=performance.now();if(!s.mine&&!s.is_highlight){s.seen=true;void storyApi('seen',{id:s.id}).catch(()=>{});}}
 function failed(){if(session===storySession){$('storyViewerStatus').textContent='Story unavailable. Choose the next story.';toggleStoryPause(true);}}
 if(s.removed){$('storyStage').append(el('p','storyNotice','This content has been removed by BaaiChat moderation.'));toggleStoryPause(true);}
 else if(s.kind==='image/jpeg'){const img=el('img');img.alt=s.caption||'Story photo by @'+s.username;img.onload=loaded;img.onerror=failed;img.src='/story-media?id='+encodeURIComponent(s.id);$('storyStage').append(img);}
 else{const v=el('video');v.playsInline=true;v.controls=true;v.muted=true;v.preload='metadata';v.onloadeddata=()=>{loaded();if(!storyPaused)v.play().catch(()=>{});};v.onerror=failed;v.onended=()=>{if(session===storySession&&!replyDialog.open)moveStory(1);};v.src='/story-media?id='+encodeURIComponent(s.id);$('storyStage').append(v);}
 storyClock=setInterval(()=>{if(session!==storySession||!$('storyViewer').open)return;if(!liveStory(s)){if(replyDialog.open)return;moveStory(1);return;}const now=performance.now(),delta=Math.min(250,now-storyLast);storyLast=now;if(document.hidden||storyPaused||!storyLoaded)return;const v=$('storyStage').querySelector('video');if(v){if(meter&&Number.isFinite(v.duration)&&v.duration>0)meter.value=Math.min(1,v.currentTime/v.duration);}else{storyElapsed+=delta;if(meter)meter.value=Math.min(1,storyElapsed/(s.seconds*1000));if(storyElapsed>=s.seconds*1000)moveStory(1);}},100);
}
$('storyViewer').addEventListener('close',()=>{storySession++;stopStoryMedia();if(mode==='profile')void loadHighlights();else void loadStories();});
$('closeStory').onclick=closeStory;$('storyPrev').onclick=()=>moveStory(-1);$('storyNext').onclick=()=>moveStory(1);$('storyPause').onclick=()=>toggleStoryPause();
$('storyViewer').addEventListener('keydown',e=>{if(e.target.tagName==='VIDEO')return;if(e.key==='ArrowRight'){e.preventDefault();moveStory(1);}if(e.key==='ArrowLeft'){e.preventDefault();moveStory(-1);}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&$('storyViewer').open)toggleStoryPause(true);});
let touchStart=null;$('storyStage').addEventListener('touchstart',e=>{touchStart=e.touches[0]?.clientX;},{passive:true});$('storyStage').addEventListener('touchend',e=>{const x=e.changedTouches[0]?.clientX;if(touchStart!==null&&Number.isFinite(x)&&Math.abs(x-touchStart)>70)moveStory(x<touchStart?1:-1);touchStart=null;},{passive:true});
$('storyViewers').onclick=()=>{
 const story=storyCurrent(),box=$('storyViewerList'),button=$('storyViewers');
 if(!story?.mine||story.removed)return;
 box.hidden=!box.hidden;
 button.setAttribute('aria-expanded',String(!box.hidden));
 if(box.hidden)return;
 toggleStoryPause(true);
 const session=storySession,more=btn('Load viewers','storyMore');
 let offset=0;
 box.replaceChildren(el('strong','','Viewers'),more);
 async function load(){
   more.disabled=true;more.textContent='Loading…';
   try{
     const result=await storyApi('viewers',{id:story.id,offset});
     if(session!==storySession||!more.isConnected||box.hidden)return;
     if(!offset){
       story.views=result.total;
       button.textContent=result.total+(result.total===1?' view':' views');
       if(!result.total)more.before(el('p','','No views yet.'));
     }
     for(const viewer of result.viewers){
       const row=el('div','storyViewRow'),name=profileLink(viewer.username,'@'+viewer.username,'viewerName');
       row.append(name);
       if(viewer.reaction){
         const [emoji,label]=storyEmotions[viewer.reaction];
         const icon=el('span','viewerReaction',emoji);
         icon.title=label;icon.setAttribute('role','img');icon.setAttribute('aria-label',label);
         row.append(icon);
       }
       more.before(row);
     }
     offset+=result.viewers.length;
     more.hidden=offset>=result.total;
     more.textContent='Show more';
   }catch{more.textContent='Try again';}finally{more.disabled=false;}
 }
 more.onclick=load;
 void load();
};
$('highlightStory').onclick=async()=>{
 const s=storyCurrent(),session=storySession,button=$('highlightStory');
 if(!s?.mine||s.removed)return;
 const active=!s.highlighted,paused=storyPaused;
 toggleStoryPause(true);
 if(!confirm(active?'Keep this Story on your profile until you remove it? Anyone who can see your posts can see it.':'Remove this Highlight? If the original Story has expired, it will be deleted.')){
  toggleStoryPause(paused);return;
 }
 button.disabled=true;
 try{
  const result=await storyApi('highlight',{id:s.id,active});
  s.highlighted=result.highlighted;
  if(session!==storySession){if(mode==='profile')void loadHighlights();else void loadStories();return;}
  if(s.is_highlight){closeStory();return;}
  button.textContent=s.highlighted?'Remove highlight':'Highlight';
  $('storyViewerStatus').textContent=s.highlighted?'Saved to your profile':'Removed from Highlights';
  toggleStoryPause(paused);
 }catch(e){if(session===storySession)$('storyViewerStatus').textContent=e.message;}
 finally{button.disabled=false;}
};
$('storyDelete').onclick=async()=>{const s=storyCurrent();if(!s?.mine)return;toggleStoryPause(true);if(!confirm(s.highlighted?'Delete this Story and its profile Highlight?':'Delete this story now?'))return;$('storyDelete').disabled=true;try{await storyApi('delete',{id:s.id});storyRows=storyRows.filter(x=>x.id!==s.id);storyQueue=storyQueue.filter(x=>x.id!==s.id);showStory();void loadStories();}catch(e){$('storyViewerStatus').textContent=e.message;}finally{$('storyDelete').disabled=false;}};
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
let verifyLoading=false,verifyState=null,verifyDraft=null,verifySource=null,verifySubmitting=false;
function renderVerification(r){
 verifyState=r;const a=r.application,box=$('verificationResult');box.replaceChildren();
 const retryable=a&&['declined','revoked'].includes(a.status);
 const linked=a&&(a.has_checkout||a.has_customer)&&!['canceled','incomplete_expired'].includes(a.billing_status);
 const alternate=a?.kind==='blue'?'gold':'blue';
 const canSwitch=a&&a.kind!=='gray'&&!r.badge&&!me.is_moderator&&!me.red_verified&&(!a.billing_status||['canceled','incomplete_expired'].includes(a.billing_status));
 for(const button of document.querySelectorAll('[data-verify]')){
  const same=a?.kind===button.dataset.verify;
  if(canSwitch&&button.dataset.verify===alternate){
   button.disabled=false;button.textContent=alternate==='gold'?'Switch to Gold':'Switch to Blue';continue;
  }
  button.disabled=!!me.red_verified||!!me.is_moderator||!!a&&(!retryable||!same&&linked&&a.has_customer);
  button.textContent=(same&&retryable?'Reapply for ':'Apply for ')+badgeInfo[button.dataset.verify][0].replace(/ Verified$/,'');
 }
 if(me.red_verified){box.append(el('p','verifyActive','Red Verified · Reserved administrator designation.'));return;}
 if(!a){box.append(el('p','privacyNote','No application submitted yet. Select a verification type above.'));return;}
 const title=el('div','verificationStateTitle');title.append(redBadge(a.kind,false),el('strong','',badgeInfo[a.kind][0]),el('span','verificationStatePill',a.status==='approved'?'Approved':a.status==='pending'?'Under review':a.status==='declined'?'Declined':'Revoked'));box.append(title);
 if(a.review_reason)box.append(el('p','privacyNote','Review: '+a.review_reason));
 if(canSwitch){
  const options=el('div','verificationActions');
  const switchButton=btn(alternate==='gold'?'Switch to Gold':'Switch to Blue','secondary');
  switchButton.onclick=()=>openVerificationForm(alternate);
  options.append(switchButton);box.append(options);
 }
 if(retryable&&!me.is_moderator){
  const actions=el('div','verificationActions');
  const retry=btn('Reapply for '+badgeInfo[a.kind][0],'verificationPay');
  retry.onclick=()=>openVerificationForm(a.kind);
  actions.append(retry);
  box.append(el('p','privacyNote','Update your details and submit again for review.'),actions);
  if(linked&&!canSwitch)box.append(el('p','privacyNote','Reapplying for the same badge keeps your billing history. You can switch badges once the checkout expires or your subscription ends.'));
  if(!a.has_customer)return;
 }
 if(a.status==='pending')box.append(el('p','privacyNote','Your application is under review. No further action is needed.'));
 if(a.kind==='blue'&&a.status==='approved'&&a.payment_waived){
  box.append(el('p','verifyActive','Your Blue Verified badge is active. No payment or subscription is required.'));
  return;
 }
 if(r.badge)box.append(el('p','verifyActive','Your '+badgeInfo[r.badge][0]+' badge is active.'));
 else if(a.status==='approved'&&a.kind!=='gray')box.append(el('p','privacyNote','Complete a monthly test subscription to display your badge. Stripe won’t charge you.'));
 if(a.kind!=='gray'&&a.billing_status)box.append(el('p','privacyNote','Test subscription: '+a.billing_status+(a.paid_until?' · Period ends '+new Date(a.paid_until).toLocaleDateString():'')));
 if(a.kind!=='gray'){
 const isReady=a.kind==='blue'?r.blue_ready:r.gold_ready,controls=el('div','verificationActions');
 if(a.status==='approved'&&!r.badge){const start=btn('Make test payment →','verificationPay');start.disabled=!isReady;start.onclick=()=>verificationBilling('checkout',start);controls.append(start);}
 if(a.has_customer){const manage=btn('Manage subscription','secondary');manage.disabled=!isReady;manage.onclick=()=>verificationBilling('portal',manage);controls.append(manage);}
 if(a.status==='approved'||a.has_customer){const refresh=btn('Refresh billing status','secondary');refresh.disabled=!isReady;refresh.onclick=()=>verificationBilling('refresh',refresh);controls.append(refresh);}
 if(!isReady&&(a.status==='approved'||a.has_customer))box.append(el('p','billingNotice','Stripe test configuration is not connected. No payment will be taken.'));
 box.append(controls);
 }
}
async function loadVerification(){if(verifyLoading||!me)return;verifyLoading=true;$('refresh').disabled=true;try{const r=await verifyApi('get');renderVerification(r);$('verificationStatus').textContent='';}catch(e){$('verificationStatus').textContent=e.message;}finally{verifyLoading=false;$('refresh').disabled=false;}}
async function verificationBilling(action,button){const original=button.textContent;if(action==='checkout')button.textContent='Opening Stripe…';button.disabled=true;$('verificationStatus').textContent='Checking Stripe test mode…';try{const r=await verifyApi(action);if(r.url){location.assign(r.url);return;}await loadVerification();void loadMyAvatar();$('verificationStatus').textContent='Billing status updated.';}catch(e){$('verificationStatus').textContent=e.message;}finally{button.textContent=original;button.disabled=false;}}
function openVerificationForm(kind){
 const previous=verifyState?.application;
 const retry=previous&&['declined','revoked'].includes(previous.status)&&previous.kind===kind;
 verifySource=previous&&previous.kind!==kind?{switchFrom:previous.kind,previousStatus:previous.status,revision:previous.revision}:{};
 verifyDraft=kind;
 $('verificationTitle').textContent=(retry?'Reapply for ':'Apply for ')+badgeInfo[kind][0];
 $('verificationLabel').value=retry?previous.label:'';
 $('verificationReference').value=retry?previous.reference_url||'':'';
 $('verificationReference').required=kind!=='blue';
 $('submitVerification').textContent=retry?'Resubmit for review':'Submit application';
 $('verificationFormStatus').textContent=retry&&previous.review_reason?'Previous review: '+previous.review_reason:'';
 if(verifySource.switchFrom){
  $('verificationTitle').textContent='Switch to '+badgeInfo[kind][0];
  $('submitVerification').textContent='Switch and submit for review';
  $('verificationFormStatus').textContent='Submitting replaces your previous application and closes any unpaid checkout. Your new badge needs a fresh review. No payment is taken now.';
 }
 $('verificationDialog').showModal();
}
for(const b of document.querySelectorAll('[data-verify]'))b.onclick=()=>openVerificationForm(b.dataset.verify);
$('cancelVerification').onclick=()=>{if(!verifySubmitting)$('verificationDialog').close();};$('verificationDialog').addEventListener('cancel',e=>{if(verifySubmitting)e.preventDefault();});
$('verificationForm').onsubmit=async e=>{e.preventDefault();if(!verifyDraft||verifySubmitting)return;verifySubmitting=true;$('submitVerification').disabled=true;try{await verifyApi('apply',{...verifySource,kind:verifyDraft,label:$('verificationLabel').value,reference:$('verificationReference').value});$('verificationDialog').close();await loadVerification();$('verificationStatus').textContent='Application submitted for review.';}catch(e){$('verificationFormStatus').textContent=e.message;}finally{verifySubmitting=false;$('submitVerification').disabled=false;}};
(async()=>{try{const r=await request('/api/account','me');signedIn(r.user);}catch(e){document.body.classList.remove('openingClips');$('signedOut').hidden=false;$('authStatus').textContent=e.message;}})();








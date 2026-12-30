/* Shared account header for the signed-in feed, messages and calls. */
(()=>{
 const get=id=>document.getElementById(id);
 const menu=get('accountMenu'),summary=get('accountSummary'),identity=get('identity');
 if(!menu||!summary||!identity)return;
 const badges={
  red:['Red Verified',''],blue:['Blue Verified · Test subscription','badgeBlue'],
  gold:['Gold Verified · Test business subscription','badgeGold'],gray:['Gray Verified · Official government designation','badgeGray']
 };
 window.bcHeaderAccount=user=>{
  identity.replaceChildren();
  if(!user){menu.open=false;get('headerAvatar').removeAttribute('href');get('headerAvatar').textContent='';get('menuUsername').textContent='';summary.setAttribute('aria-label','Account menu');get('headerProfile').href='/feed';return;}
  const name=String(user.username),handle='@'+name,username=document.createElement('span');
  username.className='headerUsername';username.textContent=handle;
  identity.append(username);get('headerAvatar').textContent=name.slice(0,2).toUpperCase();
  get('menuUsername').textContent=handle;
  summary.setAttribute('aria-label','Account menu for '+handle);
  get('headerAvatar').href=get('headerProfile').href='/feed?profile='+encodeURIComponent(name);
  const kind=user.red_verified===true?'red':user.verification;
  if(Object.hasOwn(badges,kind)){
   const badge=document.createElement('span'),[label,cls]=badges[kind];
   badge.className='redBadge '+cls;badge.dataset.kind=kind;badge.textContent='✓';badge.title=label;badge.setAttribute('aria-label',label);
   identity.append(badge);
  }
 };
 document.addEventListener('click',e=>{if(menu.open&&!menu.contains(e.target))menu.open=false;});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&menu.open){e.preventDefault();menu.open=false;summary.focus();}});
})();

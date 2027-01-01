/* Shared account header for the signed-in feed, messages and calls. */
(()=>{
 const get=id=>document.getElementById(id);
 const menu=get('accountMenu'),summary=get('accountSummary'),identity=get('identity');
 if(!menu||!summary||!identity)return;
 const badges={
  red:['Red Verified',''],blue:['Blue Verified','badgeBlue'],
  gold:['Gold Verified · Test business subscription','badgeGold'],gray:['Gray Verified · Official government designation','badgeGray']
 };
 // Share activity only on opted-in, visible pages with recent interaction.
 // Heartbeats carry no recipient or timestamp. The server owns the clock.
 let accountId=null,enabled=false,lastInput=0,lastPulse=0,revision=0,busy=false;
 async function pulse(){
  const now=Date.now();
  if(!enabled||busy||document.hidden||now-lastInput>=120000||now-lastPulse<20000)return;
  const version=revision;
  lastPulse=now;busy=true;
  try{
   const response=await fetch('/api/privacy',{method:'POST',cache:'no-store',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'activity',accountId})});
   const result=await response.json();
   if(version===revision&&(response.status===401||response.status===409||result.enabled===false))enabled=false;
  }catch{}finally{busy=false;}
 }
 function activate(id,share){
  revision++;accountId=id;enabled=Boolean(id&&share);
  lastInput=Date.now();lastPulse=0;void pulse();
 }
 let channel;
 try{
  channel=new BroadcastChannel('bc-activity');
  channel.onmessage=({data})=>{
   if(accountId&&accountId===data?.id&&typeof data.enabled==='boolean')activate(accountId,data.enabled);
  };
 }catch{}
 window.bcActivityChanged=(id,share)=>{
  if(accountId!==id)return;
  activate(id,share);
  channel?.postMessage({id,enabled});
 };
 function interacted(){
  if(document.hidden)return;
  lastInput=Date.now();void pulse();
 }
 for(const name of ['pointerdown','keydown','scroll','focus','pageshow']){
  window.addEventListener(name,interacted,{passive:true,capture:true});
 }
 document.addEventListener('visibilitychange',interacted);
 setInterval(pulse,25000);
 window.bcHeaderAccount=user=>{
  activate(user?.id,user?.activity_enabled);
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

(()=>{
 const by=id=>document.getElementById(id);
 const dialog=document.createElement('dialog');
 dialog.id='incomingCall';dialog.setAttribute('aria-labelledby','ringName');
 dialog.innerHTML='<div class="callerPic"></div><h2 id="ringName"></h2><p id="ringKind"></p><div class="ringActions"><button type="button" id="declineCall"><i class="phoneGlyph"></i>Decline</button><button type="button" id="acceptCall"><i class="phoneGlyph"></i>Accept</button></div>';
 document.body.append(dialog);
 let pending=null,busy=false,repeat,expiry,audio;
 const toggle=by('alertToggle'),help=by('alertHelp'),key='bc-alerts-v1',tag='baaichat-incoming';
 const supported=window.isSecureContext&&'Notification' in window&&'serviceWorker' in navigator&&'EventSource' in window;
 let stream=null,registration,notified=null,queued=false;
 function enabled(){
  try{return supported&&Notification.permission==='granted'&&localStorage.getItem(key)==='yes';}catch{return false;}
 }
 async function worker(){
  if(!registration){
   registration=await navigator.serviceWorker.register('/call-alerts.js',{scope:'/call-alerts/'});
  }
  if(!registration.active){
   const sw=registration.installing||registration.waiting;
   if(sw)await new Promise((resolve,reject)=>{
    const limit=setTimeout(reject,8000);
    sw.onstatechange=()=>{if(sw.state==='activated'){clearTimeout(limit);resolve();}};
   });
  }
  return registration;
 }
 function clearAlert(){
  if(!notified)return;
  notified=null;
  registration?.getNotifications({tag}).then(rows=>rows.forEach(n=>n.close())).catch(()=>{});
 }
 async function notify(call){
  if(notified===call.room||!enabled()||!document.hidden)return;
  notified=call.room;
  try{
   const reg=await worker();
   if(pending?.room!==call.room||!document.hidden||!enabled())return;
   await reg.showNotification('Incoming BaaiChat call',{body:'Open BaaiChat to answer or decline.',tag});
   if(!pending||!document.hidden||!enabled())(await reg.getNotifications({tag})).forEach(n=>n.close());
  }catch{notified=null;}
 }
 function sync(){
  const on=enabled();
  if(toggle){
   const denied=supported&&Notification.permission==='denied';
   toggle.disabled=!supported||denied;
   toggle.textContent=on?'Turn off':'Enable';
   toggle.setAttribute('aria-pressed',String(on));
   help.textContent=!supported?'This browser does not support background alerts.':denied?'Allow notifications in your browser’s site settings first.':on?'On in this browser. Keep a BaaiChat tab open.':'Get notified when you switch tabs. Keep BaaiChat open.';
  }
  if(!on||!document.hidden||by('topUser').hidden){
   stream?.close();stream=null;clearAlert();
   if(by('topUser').hidden)dismiss();
   else if(!document.hidden){void check();if(pending)ring();}
   return;
  }
  if(!stream){
   stream=new EventSource('/api/call-watch');
   stream.onmessage=()=>{if(busy)queued=true;else void check();};
  }
  if(pending)void notify(pending);
 }
 if(toggle)toggle.onclick=async()=>{
  toggle.disabled=true;
  try{
   if(enabled())localStorage.removeItem(key);
   else if(await Notification.requestPermission()==='granted'){
    await worker();localStorage.setItem(key,'yes');
   }
   sync();
  }catch{toggle.disabled=false;help.textContent='Couldn’t save alerts. Check browser permissions and try again.';}
 };

 const pushButton=by('pushToggle'),pushHelp=by('pushHelp');
 let subscribed=false,serverKey='',pushVersion=0;
 const pushCapable=supported&&'PushManager' in window;
 function showPush(on,message){
  subscribed=on;
  pushButton.disabled=false;
  pushButton.textContent=on?'Turn off':'Enable';
  pushButton.setAttribute('aria-pressed',String(on));
  pushHelp.textContent=message||(on?'Enabled on this device until sign-out or session expiration.':'Get alerts with the tab closed. Signing out turns them off.');
  by('tabAlerts').hidden=on;
 }
 async function pushStatus(){
  const version=++pushVersion;
  if(by('signedIn').hidden)return;
  if(!pushCapable){
   pushHelp.textContent='Push is unavailable here. On iPhone, add BaaiChat to your Home Screen and open it there.';
   return;
  }
  pushButton.disabled=true;
  try{
   const reg=await navigator.serviceWorker.getRegistration('/call-alerts/');
   const sub=await reg?.pushManager.getSubscription();
   const state=await request('push_status',{endpoint:sub?.endpoint});
   if(version!==pushVersion)return;
   serverKey=state.publicKey;
   if(state.enabled&&(!state.match||Notification.permission!=='granted')){
    await request('push_off');showPush(false,'Push needs to be enabled again on this device.');return;
   }
   showPush(state.match,Notification.permission==='denied'?'Allow notifications in browser settings, then enable push.':'');
  }catch{if(version===pushVersion){pushButton.textContent='Retry';pushButton.disabled=false;pushHelp.textContent='Unable to check push settings.';}}
 }
 if(pushButton){
  new MutationObserver(pushStatus).observe(by('signedIn'),{attributes:true,attributeFilter:['hidden']});
  void pushStatus();
  pushButton.onclick=async()=>{
   if(!serverKey||pushButton.textContent==='Retry')return pushStatus();
   pushButton.disabled=true;
   try{
    if(subscribed){
     await request('push_off');
     try{const current=await navigator.serviceWorker.getRegistration('/call-alerts/');const previous=await current?.pushManager.getSubscription();await previous?.unsubscribe();}catch{}
     showPush(false);
     localStorage.removeItem(key);sync();
     const reg=await navigator.serviceWorker.getRegistration('/call-alerts/');
     await Promise.all((await reg?.getNotifications({tag})||[]).map(n=>n.close()));
     return;
    }
    if(await Notification.requestPermission()!=='granted'){
     showPush(false,'Allow notifications in your browser settings first.');return;
    }
    const reg=await worker();
    const raw=serverKey.replace(/-/g,'+').replace(/_/g,'/');
    const applicationServerKey=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
    let sub=await reg.pushManager.getSubscription();
    if(sub&&String(new Uint8Array(sub.options.applicationServerKey))!==String(applicationServerKey)){
     await sub.unsubscribe();sub=null;
    }
    sub??=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
    await request('push_on',{subscription:sub.toJSON()});
    showPush(true);localStorage.removeItem(key);sync();
   }catch{pushHelp.textContent='Couldn’t finish setup. Check notification permissions and try again.';}
   finally{pushButton.disabled=false;}
  };
 }

 function unlock(){
  try{audio??=new AudioContext();if(audio.state==='suspended')audio.resume().catch(()=>{});}catch{}
 }
 for(const event of ['pointerdown','keydown'])window.addEventListener(event,unlock,{once:true});
 function ring(){
  if(!pending||document.hidden)return;
  try{navigator.vibrate?.([180,120,180]);}catch{}
  if(audio?.state!=='running')return;
  for(const delay of [0,.28]){
   const wave=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime+delay;
   wave.frequency.value=640;gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.09,t+.025);gain.gain.linearRampToValueAtTime(0,t+.21);
   wave.connect(gain).connect(audio.destination);wave.start(t);wave.stop(t+.22);
  }
 }
 function dismiss(){
  if(!pending)return;
  clearAlert();pending=null;clearInterval(repeat);clearTimeout(expiry);dialog.close();
  try{navigator.vibrate?.(0);}catch{}
 }
 async function request(action,extra={}){
  const res=await fetch('/api/call',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});
  if(res.status===401){dismiss();stream?.close();stream=null;}
  if(!res.ok)throw Error('Call unavailable');
  return res.json();
 }
 async function check(){
  if(busy||document.hidden&&!enabled()||by('topUser')?.hidden||document.querySelector('.stage.inCall'))return;
  busy=true;
  try{
   const {call}=await request('incoming');
   if(document.querySelector('.stage.inCall'))return;
   if(by('topUser').hidden)return;
   if(!call){if(pending){dismiss();window.refreshMissed?.();}return;}
   // The call page already handles this invitation during the handoff from Accept.
   if(by('signedIn')&&location.hash.slice(1)===call.room){dismiss();return;}
   if(pending?.room===call.room){if(document.hidden)void notify(call);return;}
   dismiss();pending=call;
   by('ringName').textContent='@'+call.username;
   by('ringKind').textContent=call.audio?'Incoming audio call':'Incoming video call';
   const face=dialog.querySelector('.callerPic'),img=new Image();
   face.textContent=call.username[0].toUpperCase();img.alt='';img.onerror=()=>img.remove();if(call.avatar){img.src='/avatar?u='+encodeURIComponent(call.username)+'&v='+encodeURIComponent(call.avatar);face.append(img);}
   dialog.showModal();by('declineCall').focus();if(document.hidden)void notify(call);ring();repeat=setInterval(ring,2600);expiry=setTimeout(()=>{dismiss();window.refreshMissed?.();},Math.max(1,call.remaining));
  }catch{}finally{busy=false;if(queued){queued=false;void check();}}
 }
 by('declineCall').onclick=async()=>{
  if(!pending)return;
  const room=pending.room;dismiss();busy=true;
  try{await request('decline',{room});}catch{}finally{busy=false;if(queued){queued=false;void check();}}
 };
 dialog.oncancel=e=>{e.preventDefault();by('declineCall').click();};
 function go(url){
  try{sessionStorage.setItem('bc-call-click',JSON.stringify({url,time:Date.now()}));}catch{}
  location.assign(url);
 }
 by('acceptCall').onclick=()=>{
  if(!pending)return;
  const call=pending;dismiss();go('/?from='+encodeURIComponent(call.username)+(call.audio?'&audio=1':'')+'#'+call.room);
 };
 for(const id of ['audioCall','call'])by(id)?.addEventListener('click',e=>{
  if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  e.preventDefault();const url=new URL(e.currentTarget.href);go(url.pathname+url.search);
 });
 if(by('missedList')){
  window.refreshMissed=async()=>{
   const list=by('missedList');
   try{
    const {items}=await request('missed');list.replaceChildren();
    if(!items.length)list.textContent='No missed calls in the last 30 days.';
    for(const item of items){
     const row=document.createElement('div'),detail=document.createElement('div'),name=document.createElement('strong'),when=document.createElement('small'),back=document.createElement('button');
     name.textContent='@'+item.username;
     when.textContent=(item.audio_only?'Audio':'Video')+' · '+new Date(item.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
     back.textContent='Call back';back.setAttribute('aria-label','Call back '+item.username+' by '+(item.audio_only?'audio':'video'));
     back.onclick=()=>go('/?to='+encodeURIComponent(item.username)+(item.audio_only?'&audio=1':''));
     detail.append(name,when);row.append(detail,back);list.append(row);
    }
   }catch{list.textContent='Unable to load missed calls.';}
  };
  new MutationObserver(()=>{if(!by('signedIn').hidden)window.refreshMissed();else by('missedList').replaceChildren();}).observe(by('signedIn'),{attributes:true,attributeFilter:['hidden']});
  if(!by('signedIn').hidden)window.refreshMissed();
 }
 window.addEventListener('pagehide',()=>{dismiss();stream?.close();stream=null;});
 window.addEventListener('pageshow',sync);
 window.addEventListener('storage',sync);
 navigator.serviceWorker?.addEventListener('message',e=>{if(e.data==='check-incoming')void check();});
 document.addEventListener('visibilitychange',sync);
 new MutationObserver(sync).observe(by('topUser'),{attributes:true,attributeFilter:['hidden']});
 setInterval(()=>{if(!document.hidden||!stream||stream.readyState!==EventSource.OPEN)void check();},2500);
 sync();
})();

'use strict';
const $=id=>document.getElementById(id);
function redMark(node,red,kind){const labels={red:['Red Verified',''],blue:['Blue Verified','badgeBlue'],gold:['Gold Verified · Test business subscription','badgeGold'],gray:['Gray Verified · Official government designation','badgeGray']};kind=red===true?'red':kind;const existing=node.querySelector('.redBadge');if(existing?.dataset.kind===kind)return;existing?.remove();if(!Object.hasOwn(labels,kind))return;const badge=document.createElement('span');badge.className='redBadge '+labels[kind][1];badge.dataset.kind=kind;badge.textContent='✓';badge.title=labels[kind][0];badge.setAttribute('aria-label',labels[kind][0]);node.append(badge);}

let me,peer='',contacts=[],threadVersion=0,lastSignature='',polling=false,seenTimer,seenBusy=false,lastSeen=new Set(),historyRequest=0;
async function request(path,action,extra={},signal){const r=await fetch(path,{signal,method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Object.assign(Error(j.error||'Request failed'),{status:r.status});return j;}
const api=(action,extra,signal)=>request('/api/messages',action,extra,signal);
let pendingText=null,sendError='',keyError='';
let ownKey=null,ownError='',currentCrypto=null,cryptoPeer=null,sendBusy=false,observer=null,urls=new Set(),pendingDecrypt=0;
const C=globalThis.BaaiCrypto;
let browserIdentity=null,deviceTimer,deviceBusy=false,deviceRun=0;
const deviceDialog=$('deviceDialog');
let needsLink=false,directOnly=false,keyBusy=false,historyError='';
function showDeviceButton(){
 $('deviceButton').textContent=ownKey||directOnly?'Devices':needsLink?'Link browser':'Retry setup';
 $('deviceButton').disabled=keyBusy;
 $('deviceButton').classList.toggle('needsLink',needsLink);
}
function useRegistration(primary,linked){
 ownKey={...browserIdentity,primary,linked};
 needsLink=false;directOnly=false;ownError='';showDeviceButton();
}
async function registerBrowser(){
 if(keyBusy)return;
 keyBusy=true;showDeviceButton();
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{
  browserIdentity=await C.identity(me.id);
  const keys=await api('key_register',{key:browserIdentity.publicKey,direct:true,accountId:me.id},controller.signal);
  if(keys.directOnly){
   directOnly=true;needsLink=false;ownError='';
  }else useRegistration(keys.primary,keys.linked);
 }catch(e){
  ownKey=null;needsLink=!!browserIdentity&&e.status===409;
  ownError=needsLink?'Link this browser to send and receive new messages.':
   !browserIdentity?'Secure storage is unavailable. Open BaaiChat in your usual browser with site storage allowed.':
   e.status===401?'Sign in again to use Messages.':'Couldn’t connect to secure messaging. Check your connection and retry.';
 }finally{
  clearTimeout(timer);keyBusy=false;showDeviceButton();
 }
}
async function retryMessaging(){
 if(keyBusy)return;
 $('linkHere').disabled=true;
 try{
  if(!ownKey)await registerBrowser();
  if(peer){encryptionLabel();await refreshHistory()}
 }finally{encryptionLabel()}
}
function deviceNote(message){$('deviceNotice').textContent=message}
async function deviceWork(fn){
 if(deviceBusy)return;
 deviceBusy=true;deviceNote('');
 try{await fn()}catch(error){deviceNote(error.message)}
 finally{deviceBusy=false}
}
function deviceButton(text,run){
 const b=document.createElement('button');b.type='button';b.textContent=text;
 b.onclick=()=>deviceWork(run);return b;
}
function stopDevicePoll(){clearInterval(deviceTimer);deviceRun++}
deviceDialog.onclose=()=>{stopDevicePoll();$('deviceBody').replaceChildren();deviceNote('')};
$('closeDevices').onclick=()=>deviceDialog.close();
async function authorizeDevice(operation,extra){
 const r=await api('device_challenge',{operation,...extra});
 if(!deviceDialog.open||!ownKey||ownKey.primary!==ownKey.publicKey)return;
 if(operation!=='link'&&r.key!==extra.key)throw Error('Device list changed. Try again.');
 const secret=await C.shared(ownKey,r.ephemeral);
 const {proof}=await C.open(secret,'device:'+operation+':'+r.key,me.id,r.encrypted);
 const link=operation==='link',remove=operation==='remove';
 const prompt=remove&&r.label==='Message recovery'?'Disable recovery on all browsers using this code? Synced recovery copies will be deleted and the code will stop working.':
  remove?'Remove '+r.label+'? This stops new deliveries and deletes synced history copies. Use Account security to sign out.':
  (link?'Link '+r.label+' to @'+me.username+' and share new chats? Only approve a code on your own device. ':'Sync history to '+r.label+'? ')+
  'This will share available direct messages in your history, including files and voice messages.';
 if(!deviceDialog.open||!confirm(prompt))return;
 const grant=await api('device_confirm',{proof,includeHistory:link});
 if(peer)void refreshHistory();
 if(remove){await deviceView();deviceNote('Removed. Sign out other sessions in Account security.');return}
 if(!grant.ticket)throw Error('Refresh Messages, then choose Sync history in Devices.');
 await syncHistory(ownKey,r.key,grant.ticket,link);
}
// Bind the copy to its account, message, original direction and destination.
// The original private key never leaves this browser.
function historyLabels(account,target,id,sender,recipient){
 return ['history:v1:'+account+':'+id+':'+sender+':'+recipient,target];
}
async function syncHistory(source,key,ticket,link,prefix=link?'Browser linked. ':''){
 const panel=$('deviceBody');
 panel.replaceChildren();
 const info=document.createElement('p');
 info.textContent='Keep Messages open until the transfer finishes. You can close this panel.';
 panel.append(info);
 let before=null,saved=0,skipped=0;

 try{
  const channel=await C.shared(source,key),contexts=new Map();
  while(true){
   deviceNote(prefix+'Syncing history… '+saved+' copied.');
   const {rows}=await api('history_batch',{key,ticket,before});
   if(!rows.length)break;
   const copies=[];
   for(const m of rows){
    before=m.id;
    try{
     const envelope=JSON.parse(m.payload);
     if(envelope.v===2&&envelope.wraps.some(w=>w.key===key))continue;
     if(!contexts.has(m.peer))contexts.set(m.peer,await C.contact(me.id,source,{id:m.peer,key:m.key,linked:m.linked}));
     const mine=m.sender===me.id;
     const ctx=messageReader(contexts.get(m.peer),mine,m.sessionSender);
     const value=await C.receive(source,ctx,m.sender,m.recipient,m.payload,mine);
     const labels=historyLabels(me.id,key,m.id,m.sender,m.recipient);
     copies.push({id:m.id,box:await C.seal(channel,...labels,value)});
    }catch{skipped++}
   }
   if(copies.length){
    const result=await api('history_store',{key,ticket,copies});
    saved+=result.saved;skipped+=copies.length-result.saved;
   }
  }
  if(deviceDialog.open)await deviceView();
  deviceNote(prefix+'Synced '+saved+' earlier message'+(saved===1?'':'s')+'.'+(skipped?' This browser couldn’t open '+skipped+'.':''));
 }catch(e){
  if(deviceDialog.open)await deviceView();
  deviceNote(prefix+'Sync paused. Choose Sync history to resume. '+e.message);
 }
}
async function readDirect(ctx,m,r){
 const sender=m.mine?me.id:ctx.id,recipient=m.mine?ctx.id:me.id;
 if(r.historyCopy){
  const local=ctx.local;
  const channel=await C.shared(local,local.primary);
  return C.open(channel,...historyLabels(me.id,local.publicKey,String(m.id),sender,recipient),r.historyCopy);
 }
 return C.receive(ctx.local,messageReader(ctx,m.mine,r.sessionSender),sender,recipient,r.payload,m.mine);
}
// A phone may have multiple isolated browser profiles. Compare only this
// account's saved key with its registered keys, never device labels or names.
function identifyBrowser(state,current,saved){
 const candidates=[saved,current].filter(key=>key?.publicKey&&key.privateKey);
 const original=candidates.find(key=>key.publicKey===state.primary);
 const linked=candidates.find(key=>state.devices.some(d=>d.key===key.publicKey));
 return {identity:original||linked||null,role:original?'original':linked?'linked':'separate'};
}
async function inspectBrowser(run){
 const state=await api('device_status');
 if(state.accountId!==me.id)throw Error('Your account changed. Refresh Messages.');
 const saved=await C.savedIdentity(me.id);
 if(!deviceDialog.open||run!==deviceRun)return null;
 const info=identifyBrowser(state,browserIdentity,saved);
 if(info.identity){
  const changed=browserIdentity?.publicKey!==info.identity.publicKey||!ownKey;
  browserIdentity=info.identity;
  useRegistration(state.primary,state.devices.map(d=>d.key));
  if(changed&&peer){
   threadVersion++;historyRequest++;clearEncryptedView();lastSignature='';
   $('history').replaceChildren();
   await refreshHistory();
  }
 }
 return {...info,state};
}
function panelText(box,text,heading=false){
 const n=document.createElement(heading?'h3':'p');n.textContent=text;box.append(n);
}
function showBrowserStatus(box,role){
 const title=role==='original'?'This is your original browser':role==='linked'?'This browser is linked':'Different browser storage';
 const line=document.createElement('strong');line.className='browserStatus';line.textContent=title;box.append(line);
 if(role==='original')panelText(box,'Your messaging key is here. You can read and send messages without a code.');
 else if(role==='linked')panelText(box,'This browser is already approved. No code is needed here.');
 else panelText(box,'This window doesn’t have the original key. Apps and private tabs can use separate storage on the same phone. Don’t clear your site data.');
}
function recoveryPrompt(state){
 const button=$('recoveryPrompt'),backup=state.devices.find(d=>d.recovery_box);
 const mine=browserIdentity?.publicKey;
 const setup=state.primary===mine&&!backup;
 const restore=backup&&state.primary!==mine&&!state.devices.some(d=>d.key===mine);
 button.hidden=!setup&&!restore;
 button.textContent=setup?'Protect your chats · Set up recovery':'Restore chats with your recovery code';
 button.onclick=()=>$('deviceButton').click();
}
async function updateRecoveryPrompt(){
 const state=await api('device_status');
 if(state.accountId===me.id)recoveryPrompt(state);
}
function recoveryForm(box,title,label,submit){
 panelText(box,title,true);
 const form=document.createElement('form'),field=document.createElement('input'),ok=document.createElement('button');
 form.className='restoreForm';field.type='password';field.autocomplete='off';field.spellcheck=false;
 field.maxLength=48;field.required=true;field.placeholder='Message recovery code';
 field.setAttribute('aria-label','Message recovery code');
 ok.textContent=label;form.append(field,ok);box.append(form);
 form.onsubmit=e=>{
  e.preventDefault();
  if(deviceBusy)return;
  const code=field.value.trim();field.value='';
  void deviceWork(()=>submit(code));
 };
}
async function setupBackup(state){
 const run=deviceRun,box=$('deviceBody'),primary=state.primary;
 if(state.devices.length>=3)throw Error('Remove one linked browser to make room for recovery.');
 const backup=await C.createBackup(me.id,primary);
 if(run!==deviceRun||!deviceDialog.open)return;
 box.replaceChildren();
 panelText(box,'Save your message recovery code',true);
 panelText(box,'Keep it in your password manager or write it down away from this phone. Never send it to anyone, including support. Anyone with this code and access to your account can read protected chats.');
 const secret=document.createElement('code');secret.className='recoverySecret';secret.textContent=backup.code;box.append(secret);
 panelText(box,'Recovery uses one linked browser slot. This adds new direct and group messages and copies earlier direct messages this browser can read. It cannot recover missing keys or earlier group history.');
 recoveryForm(box,'Enter the saved code to confirm','Enable recovery',async code=>{
  await C.openBackup(me.id,primary,backup,code);
  if(run!==deviceRun||!deviceDialog.open||ownKey?.publicKey!==primary)return;
  const request=await api('device_request',{key:backup.key});
  const challenge=await api('device_challenge',{operation:'link',code:request.code});
  if(challenge.key!==backup.key)throw Error('Recovery setup changed. Try again.');
  const secret=await C.shared(ownKey,challenge.ephemeral);
  const {proof}=await C.open(secret,'device:link:'+backup.key,me.id,challenge.encrypted);
  if(run!==deviceRun||!deviceDialog.open)return;
  const grant=await api('device_confirm',{proof,includeHistory:true,backup:backup.recovery_box});
  $('recoveryPrompt').hidden=true;
  if(peer)void refreshHistory();
  await syncHistory(ownKey,backup.key,grant.ticket,true,'Message recovery enabled. ');
 });
}
function restoreBackup(state){
 const run=deviceRun,box=$('deviceBody'),device=state.devices.find(d=>d.recovery_box);
 const expected=browserIdentity.publicKey;
 box.replaceChildren();
 panelText(box,'Restore on a trusted browser only. You’ll be able to read protected chats here after signing in. The code stays on this device.');
 recoveryForm(box,'Restore your chats','Restore messages',async code=>{
  const key=await C.openBackup(me.id,state.primary,device,code);
  const now=await api('device_status');
  if(now.accountId!==me.id||now.primary!==state.primary||
    !now.devices.some(d=>d.key===key.publicKey&&d.recovery_box===device.recovery_box))throw Error('Recovery changed. Reopen Devices.');
  if(run!==deviceRun||!deviceDialog.open)return;
  if(sendBusy||recording||voiceDraft)throw Error('Finish your current message first.');
  await C.saveRestored(me.id,expected,key);
  browserIdentity=key;
  useRegistration(now.primary,now.devices.map(d=>d.key));
  recoveryPrompt(now);
  if(peer){
   threadVersion++;historyRequest++;clearEncryptedView();lastSignature='';
   $('history').replaceChildren();await refreshHistory();
  }
  if(run===deviceRun&&deviceDialog.open){
   box.replaceChildren();panelText(box,'Recovery key restored',true);
   panelText(box,'This browser can now open messages covered by your recovery code.');
   box.append(deviceButton('Return to chat',()=>deviceDialog.close()));
  }
  void refresh();
 });
}
function offerRecovery(box,info){
 const backup=info.state.devices.find(d=>d.recovery_box);
 recoveryPrompt(info.state);
 if(info.role==='original'&&!backup){
  panelText(box,'Set up recovery before losing this device. A password reset alone cannot restore encrypted chats.');
  box.append(deviceButton('Set up message recovery',()=>setupBackup(info.state)));
 }else if(info.role==='separate'&&backup){
  box.append(deviceButton('Restore with recovery code',()=>restoreBackup(info.state)));
 }else if(backup){
  panelText(box,'Recovery is set up for new messages. Earlier direct messages need a completed history sync.');
 }
}
async function deviceView(){
 stopDevicePoll();
 const run=deviceRun,box=$('deviceBody');
 const info=await inspectBrowser(run);
 if(!info||!deviceDialog.open||run!==deviceRun)return;
 const {state,role}=info,mine=browserIdentity.publicKey;
 box.replaceChildren();
 const primary=role==='original',linked=role==='linked';
 const note=text=>panelText(box,text);
 showBrowserStatus(box,role);offerRecovery(box,info);
 if(!primary&&!linked){
  if(directOnly)note('You can send messages and receive new replies here.');
  note('If you also have the original browser, you can link this one to sync available direct messages from your history.');
  box.append(deviceButton('Link this browser',async()=>{
   const r=await api('device_request',{key:mine});
   if(!deviceDialog.open||deviceRun!==run)return;
   box.replaceChildren();
   note('Enter this code in Messages → Devices on your original browser.');
   const code=document.createElement('strong');code.className='deviceCode';code.textContent=r.code.slice(0,5)+' '+r.code.slice(5);box.append(code);
   note('Expires in 5 minutes. Keep this screen open. Your chats will update automatically after approval.');
   const until=Date.now()+300000;
   let checking=false;
   deviceTimer=setInterval(async()=>{
    if(checking||document.hidden)return;
    checking=true;
    try{
     const current=await api('device_status');
     if(run!==deviceRun||!deviceDialog.open)return;
     if(current.devices.some(d=>d.key===mine)){
      stopDevicePoll();
      useRegistration(current.primary,current.devices.map(d=>d.key));
      deviceDialog.close();void refreshHistory();void refresh();
     }else if(Date.now()>until){
      await deviceView();deviceNote('Code expired. Get a new code.');
     }
    }catch{deviceNote('Connection interrupted. Reopen Devices to check the link.')}
    finally{checking=false}
   },3500);
  }));
  return;
 }
 if(primary){
  const add=deviceButton('Link another browser',()=>{
   add.remove();
   const help=document.createElement('p');
   help.textContent='On the other browser, choose Messages → Devices → Link this browser. Enter its code here only if you want to share your chats with it.';
   const section=document.createElement('div');
   box.prepend(section);section.append(help);
  const form=document.createElement('form'),field=document.createElement('input'),submit=document.createElement('button');
  field.type='text';field.autocomplete='off';field.maxLength=11;field.placeholder='XXXXX XXXXX';field.setAttribute('aria-label','Linking code');
  submit.textContent='Link device';
  form.append(field,submit);section.append(form);field.focus();
  form.onsubmit=e=>{
   e.preventDefault();
   const code=field.value.toUpperCase().replace(/\s/g,'');
   if(!/^[0-9A-F]{10}$/.test(code))return deviceNote('Enter the 10 characters on your new device.');
   void deviceWork(()=>authorizeDevice('link',{code}));
  };
  });
  box.append(add);
 }
 if(!state.devices.length)return;
 const h=document.createElement('h3');h.textContent='Linked browsers · '+state.devices.length+' of 3';box.append(h);
 for(const d of state.devices){
  const row=document.createElement('div'),name=document.createElement('span');
  row.className='deviceRow';name.textContent=d.label+(d.key===mine?' · This browser':'')+' · '+new Date(d.linked_at).toLocaleString();
  row.append(name);
  if(primary){
   const buttons=document.createElement('div');buttons.className='deviceActions';
   buttons.append(deviceButton('Sync history',()=>authorizeDevice('sync',{key:d.key})),deviceButton(d.recovery_box?'Disable recovery':'Remove',()=>authorizeDevice('remove',{key:d.key})));
   row.append(buttons);
  }
  box.append(row);
 }
 note('New messages stay until deleted. Older test messages still expire after 7 days. Sign out unused sessions in Account security.');
}
$('deviceButton').onclick=()=>{
 if(deviceBusy||keyBusy)return;
 if(!ownKey&&!needsLink&&!directOnly){void retryMessaging();return}
 $('deviceTitle').textContent='Messaging devices';$('deviceBody').textContent='Checking devices…';deviceDialog.showModal();void deviceWork(deviceView);
};

function sendState(){
 if(currentCrypto?.review)return ['Your contact’s safety code changed. Compare codes before sending.','Verify'];
 if(currentCrypto)return null;
 if(needsLink)return ['This browser was removed. Get approval to use it again.','Link browser'];
 if(ownError||keyError||historyError)return [ownError||keyError||historyError,'Retry'];
 return ['Setting up secure messaging…','Connecting…',true];
}
function encryptionLabel(){
 const c=currentCrypto,state=sendState();
 $('encryptionNotice').hidden=!c;
 $('securityDetails').hidden=!c;
 if(c){
  $('encryptionStatus').textContent=c.review?'Messaging devices changed.':c.verified?'End-to-end encrypted preview · Contact verified':'End-to-end encrypted preview';
  $('contactCode').textContent=c.safety;
  $('verifyContact').disabled=c.verified;
  $('verifyContact').textContent=c.verified?'Verified on this browser':'Codes match';
 }
 const guide=$('sendGuide'),action=$('linkHere');
 guide.hidden=action.hidden=!state;
 if(state){
  if(guide.textContent!==state[0])guide.textContent=state[0];
  if(action.textContent!==state[1])action.textContent=state[1];
  action.disabled=keyBusy||!!state[2];
 }else guide.textContent='';
 $('send').hidden=$('fileAttach').hidden=!!state;
 $('recordVoice').hidden=!!state&&!recording;
 $('send').disabled=$('fileAttach').disabled=!!state||sendBusy;
 $('recordVoice').disabled=(!!state||sendBusy||!globalThis.MediaRecorder||!navigator.mediaDevices?.getUserMedia)&&!recording;
 if(state)stopTyping();
}
$('linkHere').onclick=()=>{
 if(needsLink){$('deviceButton').click();return}
 if(currentCrypto?.review){
  $('body').blur();
  $('securityDetails').open=true;
  $('verifyContact').focus();return;
 }
 void retryMessaging();
};
// Always include this sender in its own conversation. Single-session
// delivery and per-chat reply routes are checked on the server.
function directIdentity(identity,self){
 if(!identity||!self?.primary_key||self.removed)return null;
 const linked=new Set(self.direct||self.linked);
 if(self.primary_key!==identity.publicKey)linked.add(identity.publicKey);
 return {...identity,primary:self.primary_key,linked:[...linked].sort()};
}
async function prepareEncryption(other,version,self){
 const local=directIdentity(browserIdentity,self);
 if(!local||!other?.key){
 keyError=local?'Ask @'+peer+' to open Messages once to set up encryption. This chat will update automatically.':'';
 currentCrypto=null;cryptoPeer=null;encryptionLabel();return;
}const fingerprint=JSON.stringify([other.id,other.key,other.linked,local.primary,local.linked]);
if(currentCrypto&&cryptoPeer===fingerprint)return;try{const next=await C.contact(me.id,local,other);next.local=local;if(version!==threadVersion)return;currentCrypto=next;cryptoPeer=fingerprint;keyError='';encryptionLabel();}catch(e){if(version!==threadVersion)return;currentCrypto=null;cryptoPeer=null;keyError=e.message;encryptionLabel();}}
$('verifyContact').onclick=async()=>{const ctx=currentCrypto,version=threadVersion;if(!ctx)return;try{await C.verify(ctx);if(version===threadVersion&&ctx===currentCrypto){encryptionLabel();for(const row of $('history').querySelectorAll('[data-decoded="failed"]'))row.remove();lastSignature='';await refreshHistory();}}catch(e){$('encryptionStatus').textContent=e.message;}};
function clearEncryptedView(){timeline=null;historyError='';$('securityDetails').open=false;keyError='';sendError='';fileUI.clear();observer?.disconnect();observer=null;for(const url of urls)URL.revokeObjectURL(url);urls.clear();currentCrypto=null;cryptoPeer=null;encryptionLabel();}
function validMime(mime){return typeof mime==='string'&&/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)(;[^\r\n]{1,100})?$/i.test(mime);}
async function sendEncrypted(name,ctx,value,signal){
 if(!ctx)throw Error('Both participants must enable encryption first.');
 const version=threadVersion;
 async function submit(active){
  const encrypted=await C.deliver(active.local,active,me.id,active.id,value);
  if(encrypted.length>3800000)throw Error('Attachment exceeds the encrypted size limit.');
  return api('send',{username:name,encrypted,senderId:me.id,recipientId:active.id,
   senderKey:active.local.publicKey,direct:true,recipientKey:active.pinnedKey},signal);
 }
 try{return await submit(ctx)}
 catch(error){
  // Only this rejection is guaranteed to happen before the insert.
  // Never automatically retry a timeout or an unconfirmed send.
  if(error.status!==409||error.message!=='Messaging devices changed. Refresh and try again.'||
     version!==threadVersion||signal?.aborted)throw error;
  const page=await api('history',{username:name,device:ctx.local.publicKey},signal);
  if(page.contact.id!==ctx.id||version!==threadVersion||page.self.removed)throw error;
  await prepareEncryption(page.contact,version,page.self);
  const fresh=currentCrypto;
  if(!fresh||fresh.review||fresh.id!==ctx.id||version!==threadVersion)throw error;
  return submit(fresh);
 }
}

let typingTimer,typingPeer='',lastTypingSent=0,typingQueue=Promise.resolve();
function publishTyping(name,active){typingQueue=typingQueue.catch(()=>{}).then(()=>api('typing',{username:name,active})).catch(()=>{});}
function stopTyping(){clearTimeout(typingTimer);if(typingPeer)publishTyping(typingPeer,false);typingPeer='';lastTypingSent=0;}
function onTyping(){if(!currentCrypto||currentCrypto.review||!peer||document.hidden||!$('body').value.trim()){stopTyping();return;}const now=Date.now();if(typingPeer!==peer||now-lastTypingSent>=2500){typingPeer=peer;lastTypingSent=now;publishTyping(peer,true);}clearTimeout(typingTimer);typingTimer=setTimeout(stopTyping,3500);}
function showTyping(active){const el=$('typingIndicator');if(!el)return;el.hidden=!active;$('typingName').textContent=peer?'@'+peer+' is typing':'Typing';}
$('body').addEventListener('input',onTyping);$('body').addEventListener('blur',stopTyping);window.addEventListener('pagehide',stopTyping);
let recording=null,recordToken=0,recordInterval,recordTimeout,voiceDraft=null,voicePreviewUrl='',recordStarting=false;
function stopMic(state){try{if(state?.recorder?.state!=='inactive')state.recorder.stop();}catch{}state?.stream?.getTracks().forEach(t=>t.stop());}
function cancelRecording(){recordToken++;recordStarting=false;clearInterval(recordInterval);clearTimeout(recordTimeout);const prev=recording;recording=null;if(prev)stopMic(prev);voiceDraft=null;if(voicePreviewUrl)URL.revokeObjectURL(voicePreviewUrl);voicePreviewUrl='';$('voicePreview').removeAttribute('src');$('voicePreview').hidden=true;$('voicePanel').hidden=true;$('voiceStatus').textContent='';$('sendVoice').disabled=true;$('recordVoice').classList.remove('recording');$('recordVoice').setAttribute('aria-label','Record voice message');$('recordVoice').title='Record voice message';}
function finishRecording(){if(!recording)return;clearInterval(recordInterval);clearTimeout(recordTimeout);$('voiceStatus').textContent='Preparing recording…';stopMic(recording);}
$('recordVoice').onclick=async()=>{if(recording){finishRecording();return;}if(recordStarting||!peer||!currentCrypto||sendBusy)return;cancelRecording();const token=recordToken,version=threadVersion;recordStarting=true;$('voicePanel').hidden=false;$('voiceStatus').textContent='Requesting microphone…';try{const stream=await navigator.mediaDevices.getUserMedia({audio:true});if(token!==recordToken||version!==threadVersion){stream.getTracks().forEach(t=>t.stop());return;}const choices=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'];const mime=choices.find(t=>MediaRecorder.isTypeSupported(t));let rec;try{rec=new MediaRecorder(stream,{...(mime?{mimeType:mime}:{}),audioBitsPerSecond:32000});}catch(e){try{rec=new MediaRecorder(stream,mime?{mimeType:mime}:{});}catch(err){stream.getTracks().forEach(t=>t.stop());throw err;}}const state={recorder:rec,stream,chunks:[],bytes:0,started:Date.now()};recording=state;recordStarting=false;rec.ondataavailable=e=>{if(token!==recordToken)return;if(e.data.size){state.bytes+=e.data.size;state.chunks.push(e.data);}if(state.bytes>350000)finishRecording();};rec.onerror=()=>{if(token===recordToken){cancelRecording();$('threadStatus').textContent='Recording failed. Try again.';encryptionLabel();}};rec.onstop=()=>{stream.getTracks().forEach(t=>t.stop());if(token!==recordToken||version!==threadVersion)return;clearInterval(recordInterval);clearTimeout(recordTimeout);recording=null;$('recordVoice').classList.remove('recording');$('recordVoice').title='Record voice message';$('recordVoice').setAttribute('aria-label','Record voice message');const type=rec.mimeType||state.chunks[0]?.type;const blob=new Blob(state.chunks,{type});if(!blob.size||blob.size>350000||!validMime(blob.type)){cancelRecording();$('threadStatus').textContent='Recording unavailable or too large. Try a shorter recording.';encryptionLabel();return;}voiceDraft=blob;voicePreviewUrl=URL.createObjectURL(blob);$('voicePreview').src=voicePreviewUrl;$('voicePreview').hidden=false;$('voiceStatus').textContent='Voice message ready';$('sendVoice').disabled=false;encryptionLabel();};rec.start(250);$('recordVoice').classList.add('recording');$('recordVoice').title='Stop recording';$('recordVoice').setAttribute('aria-label','Stop recording');$('voiceStatus').textContent='Recording 0:00 / 0:30';recordInterval=setInterval(()=>{const sec=Math.min(30,Math.floor((Date.now()-state.started)/1000));$('voiceStatus').textContent='Recording 0:'+String(sec).padStart(2,'0')+' / 0:30';},250);recordTimeout=setTimeout(finishRecording,30000);}catch(e){if(token===recordToken){cancelRecording();$('threadStatus').textContent='Microphone unavailable. Allow microphone access and try again.';encryptionLabel();}}finally{if(token===recordToken)recordStarting=false;}};
$('cancelVoice').onclick=()=>{cancelRecording();encryptionLabel();};
$('sendVoice').onclick=async()=>{if(!voiceDraft||!currentCrypto||!peer||sendBusy)return;const draft=voiceDraft,ctx=currentCrypto,name=peer,version=threadVersion;sendBusy=true;$('sendVoice').disabled=true;encryptionLabel();try{await sendEncrypted(name,ctx,{type:'voice',mime:draft.type,data:C.b64(await draft.arrayBuffer())});if(version===threadVersion){cancelRecording();await refreshHistory();$('history').scrollTop=$('history').scrollHeight;}await refresh();}catch(e){if(version===threadVersion){$('threadStatus').textContent=e.message;$('sendVoice').disabled=false;}}finally{sendBusy=false;encryptionLabel();}};
window.addEventListener('pagehide',cancelRecording);

function tone(name){return Array.from(name).reduce((a,c)=>a+c.charCodeAt(0),0)%4;}
function contactProfile(link,name){
 link.href='/feed?profile='+encodeURIComponent(name);
 link.setAttribute('aria-label','View @'+name+'’s profile');
 link.dataset.tone=tone(name);
 link.textContent=name.slice(0,1);
}
function renderContacts(){const names=[...new Set([...contacts.map(x=>x.username),...(peer?[peer]:[])])];const list=$('contacts');list.replaceChildren();$('inboxCount').textContent=String(names.length);if(!names.length){const p=document.createElement('p');p.className='contact-empty';p.textContent='No conversations yet';list.append(p);}for(const name of names){const info=contacts.find(c=>c.username===name);const row=document.createElement('div');row.className='contact';row.setAttribute('aria-current',String(peer===name));const avatar=document.createElement('a');avatar.className='avatar';contactProfile(avatar,name);const b=document.createElement('button');b.type='button';b.className='openConversation';const wrap=document.createElement('span');wrap.className='contact-info';const title=document.createElement('span');title.className='contact-name';title.textContent='@'+name;redMark(title,info?.red_verified,info?.verification);const meta=document.createElement('span');meta.className='contact-meta';meta.textContent=info?.latest?new Date(info.latest).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'New conversation';wrap.append(title,meta);b.append(wrap);row.append(avatar,b);if(info?.unread>0){const count=document.createElement('span');count.className='unread';count.textContent=info.unread>99?'99+':String(info.unread);count.setAttribute('aria-label',info.unread+' unread');b.append(count);}b.onclick=()=>openThread(name);list.append(row);}}
function openThread(name){stopTyping();cancelRecording();clearEncryptedView();showTyping(false);peer=name;threadVersion++;lastSignature='';lastSeen=new Set();clearTimeout(seenTimer);$('history').replaceChildren();$('body').value='';$('threadStatus').textContent='';$('empty').hidden=true;$('thread').hidden=false;$('workspace').classList.add('chat-open');$('peer').textContent='@'+name;redMark($('peer'),contacts.find(c=>c.username===name)?.red_verified,contacts.find(c=>c.username===name)?.verification);contactProfile($('avatar'),name);$('call').href='/?to='+encodeURIComponent(name);$('audioCall').href=$('call').href+'&audio=1';renderContacts();void refreshHistory();}
$('back').onclick=()=>{stopTyping();cancelRecording();clearEncryptedView();showTyping(false);peer='';threadVersion++;clearTimeout(seenTimer);lastSeen.clear();$('workspace').classList.remove('chat-open');$('thread').hidden=true;$('empty').hidden=false;renderContacts();void refresh();};
function deleteControl(mine,remove){
 const button=document.createElement('button');
 button.type='button';button.textContent='•••';button.className='deleteControl';
 button.setAttribute('aria-label','Message options');
 button.onclick=()=>{
  const dialog=document.createElement('dialog');
  dialog.className='deleteDialog';
  dialog.setAttribute('aria-label','Delete message');
  const line=document.createElement('p');line.textContent='Delete this message?';
  dialog.append(line);
  const choice=(title,scope)=>{
   const b=document.createElement('button');b.textContent=title;b.type='button';dialog.append(b);
   b.onclick=async()=>{
    if(!scope)return dialog.close();
    if(!button.isConnected){dialog.close();return}
    dialog.querySelectorAll('button').forEach(el=>el.disabled=true);
    try{await remove(scope);dialog.close()}
    catch(error){line.textContent=error.message;dialog.querySelectorAll('button').forEach(el=>el.disabled=false)}
   };
  };
  choice('Delete for me','me');
  if(mine)choice('Delete for everyone','everyone');
  choice('Cancel');dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
 };
 return button;
}
function directDelete(row,m){
 const version=threadVersion;
 return deleteControl(m.mine,async scope=>{
  if(version!==threadVersion)return;
  await api('delete_message',{scope,id:String(m.id)});
  if(version!==threadVersion)return;
  historyRequest++;
  if(timeline)timeline.items=timeline.items.filter(item=>String(item.id)!==String(m.id));
  BaaiFiles.release(row,urls);row.remove();lastSignature='';
  await refreshHistory();void refresh();
 });
}
function receipt(row,m){const meta=row.querySelector('.meta');if(!meta)return;if(!meta.querySelector('.deleteControl'))meta.append(directDelete(row,m));if(!m.mine)return;let ticks=meta.querySelector('.ticks');if(!ticks){ticks=document.createElement('span');ticks.className='ticks';ticks.textContent='✓✓';ticks.setAttribute('role','img');meta.append(ticks);}ticks.classList.toggle('seen',!!m.read_at);ticks.setAttribute('aria-label',m.read_at?'Seen by recipient':'Sent');ticks.title=m.read_at?'Seen at '+new Date(m.read_at).toLocaleString():'Sent';let seen=meta.querySelector('.seen-label');if(m.read_at&&!seen){seen=document.createElement('span');seen.className='seen-label';seen.textContent='Seen';meta.append(seen);}}
function markReadable(row,m){if(!m.mine&&!m.read_at&&!lastSeen.has(String(m.id)))row.dataset.unread='true';scheduleSeen();}
// A signed-out sender may no longer be in the active delivery list. Use
// the send-time key for this row only, never for a future message.
function messageReader(ctx,mine,sessionSender){
 if(!sessionSender||(!mine&&(ctx.verified||ctx.review)))return ctx;
 const field=mine?'knownMine':'knownTheirs';
 return {...ctx,[field]:[...ctx[field],sessionSender]};
}
function recoveryOptions(){
 if(deviceDialog.open||deviceBusy)return;
 $('deviceTitle').textContent='Earlier messages';
 $('deviceBody').textContent='Checking the key saved in this browser…';
 deviceDialog.showModal();
 void deviceWork(checkEarlier);
}
async function checkEarlier(){
 stopDevicePoll();
 const run=deviceRun,box=$('deviceBody'),name=peer;
 const info=await inspectBrowser(run);
 if(!info||!deviceDialog.open||run!==deviceRun||peer!==name)return;
 box.replaceChildren();showBrowserStatus(box,info.role);offerRecovery(box,info);
 if(info.identity){
  // Re-request interrupted rows, including copies synced since this tab opened.
  for(const row of $('history').querySelectorAll('[data-decoded="failed"],[data-decoded="retry"]')){
   if(row._message?.large)continue;
   row.classList.remove('priorDevice');delete row.dataset.decoded;
   row.querySelector('.bubble').textContent='Checking message…';
  }
  await refreshHistory();
  hydrateVisible();
  if(!deviceDialog.open||run!==deviceRun)return;
  if(info.role==='linked')panelText(box,'If history is incomplete, choose Sync history next to this browser in the original browser’s Devices list.');
  box.append(deviceButton('Return to chat',()=>deviceDialog.close()));
 }else{
  panelText(box,'If you opened a link inside an app, open Safari or Chrome directly on this phone and visit www.baaichat.com/messages in your usual profile.');
  box.append(deviceButton('Copy Messages link',async()=>{
   await navigator.clipboard.writeText(location.origin+'/messages');
   deviceNote('Link copied. Paste it in the browser where you first used Messages.');
  }));
 }
 panelText(box,'If the original key is gone, you can ask @'+name+' to resend the missing messages.');
 box.append(deviceButton('Draft a resend request',()=>{
  if(peer!==name)return;
  const field=$('body');
  if(field.value.trim()){deviceNote('Finish your existing draft first.');return}
  field.value='I can’t open some earlier messages in this chat. Could you resend them?';
  deviceDialog.close();field.focus();
 }));
}
async function decryptRow(row,m,version){if(!currentCrypto||row.dataset.loading==='true'||row.dataset.decoded==='true'||pendingDecrypt>=3)return;const ctx=currentCrypto;row.dataset.loading='true';pendingDecrypt++;const bubble=row.querySelector('.bubble');try{const r=await api('payload',{id:String(m.id),device:ctx.local.publicKey},AbortSignal.timeout(18000));const value=await readDirect(ctx,m,r);if(version!==threadVersion||!row.isConnected)return;if(value.type==='text'&&typeof value.text==='string'&&value.text.length<=2000){bubble.textContent=value.text;}else if(value.type==='voice'&&validMime(value.mime)&&typeof value.data==='string'&&value.data.length<=470000){const bytes=C.un64(value.data);if(bytes.length>350000)throw Error('Voice message is too large');const url=URL.createObjectURL(new Blob([bytes],{type:value.mime}));urls.add(url);bubble.replaceChildren(document.createTextNode('Voice message'));const audio=document.createElement('audio');audio.controls=true;audio.preload='metadata';audio.src=url;bubble.append(audio);}else if(value.type==='attachment'){bubble.replaceChildren();BaaiFiles.render(value,bubble,urls);}else throw Error('Unsupported encrypted message');row.dataset.decoded='true';markReadable(row,m);}catch(e){if(version===threadVersion&&row.isConnected){if(e.message==='Earlier device'){
 row.classList.add('priorDevice');
 const action=document.createElement('button');
 action.type='button';action.className='syncEarlier';action.textContent='Check this browser';
 action.onclick=recoveryOptions;
 bubble.replaceChildren(document.createTextNode('Some earlier messages couldn’t be opened.'),action);
 row.dataset.decoded='failed';
}else if(e.name==='TimeoutError'||e.name==='AbortError'||e instanceof TypeError||e.status>=500||e.status===429){
 const retry=document.createElement('button');
 retry.type='button';retry.className='syncEarlier';retry.textContent='Retry loading message';
 row.dataset.decoded='retry';
 retry.onclick=()=>{if(row.isConnected&&version===threadVersion)void decryptRow(row,m,version)};
 bubble.replaceChildren(retry);
 const attempt=Number(row.dataset.retries||0);
 if(!m.large&&attempt<2){
  row.dataset.retries=String(attempt+1);
  setTimeout(()=>{
   if(version!==threadVersion||!row.isConnected||row.dataset.decoded!=='retry')return;
   delete row.dataset.decoded;hydrateVisible();
  },e.status===429?30000:1200*(attempt+1));
 }
}else{
 bubble.textContent=e.status===401?'Sign in again to load this message.':'Unable to decrypt this message.';
 row.dataset.decoded='failed';
}}}finally{
 pendingDecrypt--;row.dataset.loading='false';
 if(row.isConnected&&version===threadVersion)requestAnimationFrame(hydrateVisible);
}}
function hydrateVisible(){if(!currentCrypto||document.hidden)return;const box=$('history'),r=box.getBoundingClientRect();for(const row of box.querySelectorAll('[data-encrypted=true]')){if(pendingDecrypt>=3)break;if(!row._message||row._message.large||row.dataset.decoded||row.dataset.loading==='true')continue;const b=row.getBoundingClientRect();if(b.bottom>=r.top-160&&b.top<=r.bottom+160)void decryptRow(row,row._message,threadVersion);}}
// Poll only the latest page. Keep older pages in this conversation until
// the user switches threads or the messages reach their original expiry.
let timeline=null;
function updateTimeline(page,older=false){
 const box=$('history');
 const anchor=older?box.querySelector('.message-row'):null;
 const top=anchor?.getBoundingClientRect().top;
 const expanded=older||timeline?.expanded;
 if(!expanded)timeline={items:page.messages,more:page.hasMore};
 else{
  const floor=page.messages[0]?.id;
  const unique=new Map(timeline.items.filter(m=>older||(page.hasMore&&floor&&BigInt(m.id)<BigInt(floor))).map(m=>[m.id,m]));
  for(const m of page.messages)unique.set(m.id,m);
  const items=[...unique.values()].filter(m=>m.retained||Date.parse(m.created_at)>Date.now()-7*86400000)
   .sort((a,b)=>a.id.length-b.id.length||a.id.localeCompare(b.id));
  timeline={items,more:older?page.hasMore:timeline.more,expanded:true};
 }
 renderHistory(timeline.items);
 let button=box.querySelector('.olderPage');
 if(older&&anchor?.isConnected){
  const ids=new Set(page.messages.map(m=>m.id));
  for(const row of box.querySelectorAll('.message-row'))if(ids.has(row.dataset.id))box.insertBefore(row,anchor);
 }
 if(timeline.more&&timeline.items.length&&currentCrypto){
  if(!button){
   button=document.createElement('button');button.type='button';button.className='olderPage syncEarlier';
   button.textContent='Load earlier messages';box.prepend(button);
   button.onclick=async()=>{
    const version=threadVersion;
    button.disabled=true;
    try{
     const next=await api('history',{username:peer,device:browserIdentity.publicKey,before:timeline.items[0].id});
     if(threadVersion===version&&button.isConnected&&timeline&&!next.self.removed)updateTimeline(next,true);
    }catch{button.textContent='Retry loading earlier messages'}
    finally{button.disabled=false}
   };
  }
 }else button?.remove();
 if(anchor?.isConnected){
  box.scrollTop+=anchor.getBoundingClientRect().top-top;
  hydrateVisible();
 }
}
function renderHistory(items){const box=$('history');
 // An unlinked browser cannot open encrypted rows. Keep the draft and any readable legacy messages.
 if(!currentCrypto&&items.some(m=>m.encrypted)){
  if(box.querySelector('.lockedHistory')?.dataset.linking!==String(needsLink)){
   const locked=document.createElement('div'),title=document.createElement('strong');
   locked.className='lockedHistory';locked.dataset.linking=String(needsLink);title.textContent='Encrypted conversation';
   locked.append(title,document.createTextNode(needsLink?'Read earlier messages in your original browser.':'Messages will appear when secure messaging is ready.'));
   box.replaceChildren(locked);lastSignature='';
  }
  items=items.filter(m=>!m.encrypted);
  if(!items.length)return;
 }else box.querySelector('.lockedHistory')?.remove();
 const first=!lastSignature;const atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<100;const oldScroll=box.scrollTop;const existing=new Map(Array.from(box.querySelectorAll('.message-row')).map(row=>[row.dataset.id,row]));for(const el of box.querySelectorAll('.empty-message'))el.remove();const ids=new Set(items.map(m=>String(m.id)));for(const [id,row] of existing)if(!ids.has(id)){BaaiFiles.release(row,urls);row.remove();}
 for(const m of items){const id=String(m.id);let row=existing.get(id);if(row&&row.isConnected){
  if(m.synced&&!row._message?.synced&&row.dataset.decoded!=='true'){
   row.classList.remove('priorDevice');delete row.dataset.decoded;
   row.querySelector('.bubble').textContent='Opening synced message…';
   if(m.large){
    const load=document.createElement('button');load.className='fileLoad';load.type='button';load.textContent='Open encrypted attachment';
    load.onclick=()=>void decryptRow(row,row._message,threadVersion);row.querySelector('.bubble').replaceChildren(load);
   }
  }
  row._message=m;receipt(row,m);if(m.read_at)row.removeAttribute('data-unread');continue;}row=document.createElement('div');row.className='message-row'+(m.mine?' mine':'');row.dataset.id=id;row._message=m;const bubble=document.createElement('div');bubble.className='bubble';
 if(m.encrypted){row.dataset.encrypted='true';if(m.large){
 const load=document.createElement('button');load.type='button';load.textContent='Open encrypted attachment';load.className='fileLoad';
 load.onclick=()=>{void decryptRow(row,row._message,threadVersion);};bubble.append(load);
 }else bubble.textContent='Encrypted message…';}
 else if(m.kind==='call'&&/^[A-Za-z0-9_-]{32}$/.test(m.body)){bubble.textContent=m.mine?'Video call invitation sent':'Incoming video call invitation';if(!m.mine){const a=document.createElement('a');a.textContent='Join video call';a.href='/#'+m.body;a.target='_blank';a.rel='noopener';bubble.append(a);}}
 else{bubble.textContent=m.body;const legacy=document.createElement('small');legacy.className='legacy-message';legacy.textContent='Older message · unencrypted';bubble.append(legacy);}
 const meta=document.createElement('div');meta.className='meta';const time=document.createElement('time');time.textContent=new Date(m.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});meta.append(time);row.append(bubble,meta);receipt(row,m);box.append(row);if(!m.encrypted)markReadable(row,m);}
 if(!items.length){const p=document.createElement('p');p.className='empty-message';p.textContent='No messages yet. Say hello.';box.append(p);}lastSignature=items.map(x=>x.id).join(',');box.scrollTop=first||atBottom?box.scrollHeight:oldScroll;hydrateVisible();scheduleSeen();}
function scheduleSeen(){clearTimeout(seenTimer);if(!peer||document.hidden||!document.hasFocus())return;seenTimer=setTimeout(markSeen,550);}
async function markSeen(){if(seenBusy||!peer||document.hidden||!document.hasFocus()||$('thread').hidden)return;const box=$('history'),rect=box.getBoundingClientRect();if(rect.height<=0)return;const ids=Array.from(box.querySelectorAll('[data-unread=true]')).filter(row=>{const r=row.getBoundingClientRect();const visible=Math.min(r.bottom,rect.bottom)-Math.max(r.top,rect.top);return visible>Math.min(r.height*0.25,24)&&!lastSeen.has(row.dataset.id);}).map(row=>row.dataset.id).slice(0,100);if(!ids.length)return;seenBusy=true;const version=threadVersion,name=peer;try{await api('seen',{username:name,ids});if(version===threadVersion){ids.forEach(id=>lastSeen.add(id));for(const row of box.querySelectorAll('[data-unread=true]'))if(lastSeen.has(row.dataset.id))row.removeAttribute('data-unread');void refresh();}}catch{}finally{seenBusy=false;}}
$('history').addEventListener('scroll',()=>{scheduleSeen();hydrateVisible();},{passive:true});window.addEventListener('focus',()=>{scheduleSeen();void refresh();});document.addEventListener('visibilitychange',()=>{if(!document.hidden){scheduleSeen();void refresh();}else{clearTimeout(seenTimer);stopTyping();showTyping(false);}});
async function refreshHistory(){
 // A poll started before the send may still contain the previous conversation.
 if(!peer||document.hidden||pendingText?.version===threadVersion)return;
 const version=threadVersion,name=peer,requestId=++historyRequest;
 try{
 const r=await api('history',{username:name,device:browserIdentity?.publicKey});
 if(version!==threadVersion||requestId!==historyRequest)return;
 historyError='';
 if(r.self&&browserIdentity){
  const {primary_key:primary,linked}=r.self;
  if([primary,...linked].includes(browserIdentity.publicKey)){
   if(!ownKey){
    useRegistration(primary,linked);
    if(deviceDialog.open)deviceDialog.close();
   }else ownKey.linked=linked;
  }else if(primary){
   if(r.self.removed&&!needsLink){
    ownKey=null;needsLink=true;directOnly=false;ownError='This browser was removed.';
    clearEncryptedView();$('history').replaceChildren();showDeviceButton();
   }else if(!r.self.removed&&!directOnly){
    ownKey=null;needsLink=false;directOnly=true;ownError='';showDeviceButton();
   }
  }
 }
await prepareEncryption(r.contact,version,r.self);if(version!==threadVersion||requestId!==historyRequest)return;redMark($('peer'),r.contact.red_verified,r.contact.verification);updateTimeline(r);showTyping(r.typing===true);$('threadStatus').textContent=sendError;
 }catch(e){if(version===threadVersion&&requestId===historyRequest){
 historyError=e.message||'Couldn’t load this conversation.';
 if(!currentCrypto)encryptionLabel();
 $('threadStatus').textContent=sendError||(currentCrypto?historyError:'');
}}}
async function refresh(){if(polling||document.hidden)return;polling=true;try{const r=await api('list');const old=JSON.stringify(contacts);contacts=r.contacts;if(old!==JSON.stringify(contacts))renderContacts();$('sidebarStatus').textContent='';await refreshHistory();}catch(e){$('sidebarStatus').textContent=e.message;}finally{polling=false;}}
$('search').onsubmit=async e=>{e.preventDefault();$('sidebarStatus').textContent='';try{const r=await api('find',{username:$('username').value});openThread(r.contact.username);}catch(e){$('sidebarStatus').textContent=e.message;}};
function sendingRow(text){
 const box=$('history'),row=document.createElement('div'),bubble=document.createElement('div'),meta=document.createElement('div');
 row.className='message-row mine';row.dataset.pending='true';
 bubble.className='bubble';bubble.textContent=text;
 meta.className='meta';meta.textContent='Sending…';
 row.append(bubble,meta);
 box.querySelector('.empty-message')?.remove();
 box.append(row);box.scrollTop=box.scrollHeight;
 return row;
}
function confirmText(row,message){
 // Reuse this bubble on the next history refresh, keyed by the server's message ID.
 const meta=row.querySelector('.meta'),time=document.createElement('time');
 time.textContent=new Date(message.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
 meta.replaceChildren(time);
 delete row.dataset.pending;
 row.dataset.id=String(message.id);row.dataset.encrypted='true';row.dataset.decoded='true';
 receipt(row,{...message,mine:true});
 $('history').scrollTop=$('history').scrollHeight;
}
$('composer').onsubmit=async e=>{
 e.preventDefault();
 if(!peer||sendBusy)return;
 const input=$('body'),draft=input.value,text=draft.trim();
 if(!text){input.focus();return}
 if(!currentCrypto||currentCrypto.review){encryptionLabel();$('linkHere').click();return}
 const name=peer,version=threadVersion,ctx=currentCrypto;
 stopTyping();sendBusy=true;sendError='';$('threadStatus').textContent='';
 historyRequest++;
 const row=sendingRow(text);
 pendingText={version};encryptionLabel();
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),25000);
 try{
  const {message}=await sendEncrypted(name,ctx,{type:'text',text},controller.signal);
  if(!message?.id)throw Error('Missing confirmation');
  if(version!==threadVersion)return;
  confirmText(row,message);
  if(input.value===draft)input.value='';
 }catch(error){
  row.remove();
  if(version!==threadVersion)return;
  sendError=error.status?'Not sent. '+error.message:'Send unconfirmed. Check your connection and chat before trying again.';
  $('threadStatus').textContent=sendError;
 }finally{
  clearTimeout(deadline);pendingText=null;sendBusy=false;encryptionLabel();
  void refresh();
 }
};
$('body').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('composer').requestSubmit();}});
const fileUI=BaaiFiles.setup({
 button:$('fileAttach'),input:$('fileInput'),panel:$('filePanel'),caption:$('fileCaption'),send:$('fileSend'),cancel:$('fileCancel'),
 max:BaaiFiles.limit,scope:()=>threadVersion,canSend:()=>!!(currentCrypto&&!currentCrypto.review&&peer&&!sendBusy),
 report:s=>$('threadStatus').textContent=s,
 submit:async value=>{
  const ctx=currentCrypto,name=peer,version=threadVersion;
  sendBusy=true;encryptionLabel();
  try{await sendEncrypted(name,ctx,value);if(version===threadVersion){await refreshHistory();$('history').scrollTop=$('history').scrollHeight;}await refresh();}
  finally{sendBusy=false;encryptionLabel();}
 }
});
(async()=>{try{const r=await request('/api/account','me');me=r.user;if(!me){$('loginNeeded').hidden=false;window.bcAuthNavigation.requireSignIn();return;}window.rtAccount(me);redMark($('identity'),me.red_verified,me.verification);await registerBrowser();if(browserIdentity)void updateRecoveryPrompt().catch(()=>{});$('workspace').hidden=false;renderContacts();await refresh();const requested=new URLSearchParams(location.search).get('to');if(requested&&/^[a-z0-9_]{3,32}$/.test(requested)){try{const result=await api('find',{username:requested});openThread(result.contact.username);}catch(e){$('sidebarStatus').textContent=e.message;}}watchMessages();}catch{$('loginNeeded').hidden=false;}})();



// Events carry no chat content. The normal authenticated endpoint checks
// permissions again. Polling covers background tabs and network interruptions.
function watchMessages(){
 let stream,timer,queued=false;
 const updates=()=>{
  if(document.hidden)return;
  if(polling||pendingText){
   if(!queued){queued=true;setTimeout(()=>{queued=false;updates()},180)}
   return;
  }
  void refresh();
 };
 const stop=()=>{stream?.close();stream=null;clearInterval(timer)};
 const start=()=>{
  stop();
  if(document.hidden)return;
  if(window.EventSource){
   stream=new EventSource('/api/call-watch');
   stream.addEventListener('chat',updates);
  }
  timer=setInterval(updates,3000);
 };
 document.addEventListener('visibilitychange',()=>{start();updates()});
 window.addEventListener('pagehide',stop);
 window.addEventListener('pageshow',e=>{if(e.persisted){start();updates()}});
 start();
}

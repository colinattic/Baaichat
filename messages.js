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
deviceDialog.onclose=stopDevicePoll;
$('closeDevices').onclick=()=>deviceDialog.close();
async function authorizeDevice(operation,extra){
 const r=await api('device_challenge',{operation,...extra});
 if(!deviceDialog.open||!ownKey||ownKey.primary!==ownKey.publicKey)return;
 const secret=await C.shared(ownKey,r.ephemeral);
 const {proof}=await C.open(secret,'device:'+operation+':'+r.key,me.id,r.encrypted);
 const link=operation==='link',remove=operation==='remove';
 const prompt=remove?'Remove '+r.label+'? This stops new deliveries and deletes synced history copies. Use Account security to sign out.':
  (link?'Link '+r.label+' to @'+me.username+' and share new chats? Only approve a code on your own device. ':'Sync history to '+r.label+'? ')+
  'This shares all available direct message history with that browser, including files and voice messages.';
 if(!deviceDialog.open||!confirm(prompt))return;
 const grant=await api('device_confirm',{proof,includeHistory:link});
 if(peer)void refreshHistory();
 if(remove){await deviceView();deviceNote('Browser removed. Use Account security to sign out its session.');return}
 if(!grant.ticket)throw Error('Refresh Messages, then choose Sync history in Devices.');
 await syncHistory(ownKey,r.key,grant.ticket,link);
}
// Bind the copy to its account, message, original direction and destination.
// The original private key never leaves this browser.
function historyLabels(account,target,id,sender,recipient){
 return ['history:v1:'+account+':'+id+':'+sender+':'+recipient,target];
}
async function syncHistory(source,key,ticket,link){
 const panel=$('deviceBody');
 panel.replaceChildren();
 const info=document.createElement('p');
 info.textContent='Keep Messages open until the transfer finishes. You can close this panel.';
 panel.append(info);
 let before=null,saved=0,skipped=0;
 const prefix=link?'Browser linked. ':'';
 try{
  const channel=await C.shared(source,key),contexts=new Map();
  for(const includeReactions of [false,true]){
   before=null;
   while(true){
    deviceNote(prefix+'Syncing history… '+saved+' copied.');
    const {rows}=await api('history_batch',{key,ticket,before,reactions:includeReactions});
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
      const label=includeReactions?reactionSender(m.parent,m.sender):m.sender;
      const value=await C.receive(source,ctx,label,m.recipient,m.payload,mine);
      if(includeReactions)reactionIndex(value);
      const labels=historyLabels(me.id,key,includeReactions?'reaction:'+m.id:m.id,m.sender,m.recipient);
      if(!includeReactions)validateRevision(value,m.id,m.edit_version);
      copies.push({id:m.id,version:m.edit_version,box:await C.seal(channel,...labels,value)});
     }catch{skipped++}
    }
    if(copies.length){
     const result=await api('history_store',{key,ticket,copies,reactions:includeReactions});
     if(!includeReactions)saved+=result.saved;
    }
   }
  }
  if(deviceDialog.open)await deviceView();
  deviceNote(prefix+'Synced '+saved+' earlier message'+(saved===1?'':'s')+'.'+(skipped?' This browser couldn’t open '+skipped+'.':''));
 }catch(e){
  if(deviceDialog.open)await deviceView();
  deviceNote(prefix+'Sync paused. Choose Sync history to resume. '+e.message);
 }
}
function validateRevision(value,id,version){
 if((version||0)===0&&value?.edit==null)return;
 if(!version||value?.type!=='text'||value.edit?.id!==id||value.edit.version!==version)
  throw Error('Invalid message edit.');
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
async function deviceView(){
 stopDevicePoll();
 const run=deviceRun,box=$('deviceBody');
 const info=await inspectBrowser(run);
 if(!info||!deviceDialog.open||run!==deviceRun)return;
 const {state,role}=info,mine=browserIdentity.publicKey;
 box.replaceChildren();
 const primary=role==='original',linked=role==='linked';
 const note=text=>panelText(box,text);
 showBrowserStatus(box,role);
 if(!primary&&!linked){
  if(directOnly)note('You can send messages and receive new replies here.');
  note('If you also have the original browser, you can link this one to sync all available direct messages.');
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
   buttons.append(deviceButton('Sync history',()=>authorizeDevice('sync',{key:d.key})),deviceButton('Remove',()=>authorizeDevice('remove',{key:d.key})));
   row.append(buttons);
  }
  box.append(row);
 }
 note('New direct messages stay until deleted. Earlier test messages and their synced copies expire after 7 days. Sign out unused sessions in Account security.');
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
function clearEncryptedView(){chatSearch.close();edits.close();closeDelete();replies.reset();reactions.reset();timeline=null;historyError='';$('securityDetails').open=false;keyError='';sendError='';fileUI.clear();observer?.disconnect();observer=null;for(const url of urls)URL.revokeObjectURL(url);urls.clear();currentCrypto=null;cryptoPeer=null;encryptionLabel();}
function validMime(mime){return typeof mime==='string'&&/^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)(;[^\r\n]{1,100})?$/i.test(mime);}
async function sendEncrypted(name,ctx,value,signal,reaction=null,edit=null){
 if(!ctx)throw Error('Both participants must enable encryption first.');
 const version=threadVersion;
 async function submit(active){
  const sender=reaction?reactionSender(reaction.id,me.id):me.id;
  const encrypted=await C.deliver(active.local,active,sender,active.id,value);
  if(encrypted.length>3800000)throw Error('Attachment exceeds the encrypted size limit.');
  const action=edit?'edit':reaction?'react':'send';
  const editableText=action==='send'&&value.type==='text';
  return api(action,{...reaction,...edit,editableText,username:name,encrypted,senderId:me.id,recipientId:active.id,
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
$('sendVoice').onclick=async()=>{if(!voiceDraft||!currentCrypto||!peer||sendBusy)return;const draft=voiceDraft,ctx=currentCrypto,name=peer,version=threadVersion,reply=replies.current();sendBusy=true;$('sendVoice').disabled=true;encryptionLabel();try{
 const data=C.b64(await draft.arrayBuffer());
 if(version!==threadVersion||draft!==voiceDraft)return;
 await sendEncrypted(name,ctx,withReply({type:'voice',mime:draft.type,data},reply));
 if(version===threadVersion){replies.finish(reply);cancelRecording();await refreshHistory();$('history').scrollTop=$('history').scrollHeight;}await refresh();}catch(e){if(version===threadVersion){$('threadStatus').textContent=e.message;$('sendVoice').disabled=false;}}finally{sendBusy=false;encryptionLabel();}};
window.addEventListener('pagehide',cancelRecording);

function tone(name){return Array.from(name).reduce((a,c)=>a+c.charCodeAt(0),0)%4;}
function contactProfile(link,name){
 link.href='/feed?profile='+encodeURIComponent(name);
 link.setAttribute('aria-label','View @'+name+'’s profile');
 link.dataset.tone=tone(name);
 link.textContent=name.slice(0,1);
}
function activityLabel(state){
 if(state?.active===true)return 'Active now';
 const minutes=state?.lastSeenMinutes;
 if(!Number.isInteger(minutes)||minutes<0)return '';
 if(minutes<5)return 'Last seen recently';
 if(minutes<60)return 'Last seen '+minutes+'m ago';
 if(minutes<1440)return 'Last seen '+Math.floor(minutes/60)+'h ago';
 return 'Last seen '+Math.floor(minutes/1440)+'d ago';
}
function paintActivity(el,state){
 const label=activityLabel(state);
 el.classList.toggle('isActive',state?.active===true);
 if(el.id==='peerActivity')el.hidden=!label;
 const text=label||el.dataset.fallback||'';
 if(el.textContent!==text)el.textContent=text;
}
// A lost network response must never leave a green dot on screen indefinitely.
let activityExpiry;
function clearActivity(){
 clearTimeout(activityExpiry);
 paintActivity($('peerActivity'),null);
 for(const el of $('contacts').querySelectorAll('.contact-meta'))paintActivity(el,null);
 for(const contact of contacts)delete contact.activity;
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearActivity();});
window.addEventListener('offline',clearActivity);
window.addEventListener('pagehide',clearActivity);
// Folder changes affect this account's inbox only. Never open a conversation
// as a side effect of moving it or replace an open editor or unsent draft.
let inboxPage=0,viewArchived=false,inboxRequest=0,chatTarget=null,chatSaving=false,noticeTimer;
const chatDialog=$('chatDialog');
function inboxNotice(text){
 clearTimeout(noticeTimer);
 $('inboxNotice').textContent=text;
 noticeTimer=setTimeout(()=>{$('inboxNotice').textContent=''},4000);
}
function unreadBadge(el,count){
 el.hidden=!count;
 el.textContent=count>99?'99+':String(count||'');
 el.setAttribute('aria-label',count+' unread');
}
function renderContacts(){
 const list=$('contacts'),active=document.activeElement;
 const lastFocus=active?.closest('#contacts .contact')?.dataset.user;
 const fragment=document.createDocumentFragment();
 let restore;
 if(!contacts.length){
  const p=document.createElement('div');
  p.className='contact-empty';
  const title=document.createElement('strong');
  title.textContent=viewArchived?'No archived chats':'No conversations yet';
  p.append(title,viewArchived?'Use the three-dot menu on a chat to move it here.':'Find someone by username to start a chat.');
  fragment.append(p);
 }
 for(const info of contacts){
  const name=info.username,pinned=info.state==='pinned';
  const row=document.createElement('div');
  row.className='contact';
  row.dataset.user=name;
  row.setAttribute('aria-current',String(peer===name));
  const avatar=document.createElement('a');
  avatar.className='avatar';
  contactProfile(avatar,name);
  const b=document.createElement('button');
  b.type='button';
  b.className='openConversation';
  const wrap=document.createElement('span');
  wrap.className='contact-info';
  const title=document.createElement('span');
  title.className='contact-name';
  title.textContent='@'+name;
  redMark(title,info.red_verified,info.verification);
  const detail=document.createElement('span');
  detail.className='contact-detail';
  if(pinned)detail.append($('chatPinTemplate').content.cloneNode(true));
  const meta=document.createElement('span');
  meta.className='contact-meta';
  const latest=new Date(info.latest);
  meta.dataset.fallback=latest.toDateString()===new Date().toDateString()?
   latest.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}):
   latest.toLocaleDateString(undefined,{month:'short',day:'numeric'});
  meta.title=latest.toLocaleString();
  paintActivity(meta,info.activity);
  detail.append(meta);
  wrap.append(title,detail);
  b.append(wrap);
  if(info.unread>0){
   const count=document.createElement('span');
   count.className='unread';
   unreadBadge(count,info.unread);
   b.append(count);
  }
  b.onclick=()=>{if(peer!==name)openThread(name)};
  const menu=$('chatMenuTemplate').content.firstElementChild.cloneNode(true);
  menu.setAttribute('aria-label','Chat options for @'+name);
  menu.title='Chat options for @'+name;
  menu.onclick=()=>showChatOptions(info);
  row.append(avatar,b,menu);
  fragment.append(row);
  if(lastFocus===name)restore=active.matches('.chatMenu')?menu:active.matches('a')?avatar:b;
 }
 list.replaceChildren(fragment);
 if(lastFocus)(restore||$(viewArchived?'archiveOpen':'inboxOpen')).focus({preventScroll:true});
}

function showChatOptions(info){
 const pinned=info.state==='pinned',archived=info.state==='archived';
 chatTarget=info;
 $('chatTitle').textContent='@'+info.username;
 $('pinChat').hidden=archived;
 $('pinTitle').textContent=pinned?'Unpin chat':'Pin chat';
 $('pinHint').textContent=pinned?'Sort this chat by its latest message.':'Keep this chat at the top of your inbox.';
 $('archiveTitle').textContent=archived?'Move to inbox':'Archive chat';
 $('archiveHint').textContent=archived?'Return this chat to your regular conversations.':
  (pinned?'Unpin and keep in Archived until you move it back.':'Keep in Archived, even when new messages arrive.');
 $('chatError').hidden=true;
 chatDialog.showModal();
}
function closeChatOptions(){
 if(chatSaving)return;
 chatDialog.close();
 chatTarget=null;
}
$('chatClose').onclick=closeChatOptions;
chatDialog.oncancel=e=>{e.preventDefault();closeChatOptions()};
chatDialog.onclick=e=>{
 if(e.target!==chatDialog)return;
 const r=chatDialog.getBoundingClientRect();
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeChatOptions();
};
async function moveChat(to){
 if(chatSaving||!chatTarget)return;
 const {username,state:from}=chatTarget;
 chatSaving=true;
 $('chatError').hidden=true;
 for(const btn of chatDialog.querySelectorAll('button'))btn.disabled=true;
 let saved=false,conflict=false;
 try{
  await api('inbox',{username,accountId:me.id,from,to},AbortSignal.timeout(15000));
  saved=true;
 }catch(e){
  conflict=e.status===409||e.status===404;
  $('chatError').textContent=e.status?e.message:'Couldn’t confirm the change. Check your connection and try again.';
  $('chatError').hidden=false;
 }finally{
  chatSaving=false;
  for(const btn of chatDialog.querySelectorAll('button'))btn.disabled=false;
 }
 if(saved||conflict){
  closeChatOptions();
  inboxNotice(saved?(to==='pinned'?'Chat pinned':to==='archived'?'Chat archived':from==='pinned'?'Chat unpinned':'Moved to inbox'):$('chatError').textContent);
  if(saved&&to==='pinned')$('contacts').scrollTop=0;
  await loadInbox(viewArchived,saved&&to==='pinned'?0:inboxPage);
 }
}
$('pinChat').onclick=()=>moveChat(chatTarget?.state==='pinned'?'inbox':'pinned');
$('archiveChat').onclick=()=>moveChat(chatTarget?.state==='archived'?'inbox':'archived');
$('inboxOpen').onclick=()=>loadInbox(false,0);
$('archiveOpen').onclick=()=>loadInbox(true,0);
$('inboxPrev').onclick=()=>loadInbox(viewArchived,Math.max(0,inboxPage-1));
$('inboxNext').onclick=()=>loadInbox(viewArchived,inboxPage+1);

let loadingInbox=false;
async function loadInbox(archived,page){
 if(!me)return;
 const requestId=++inboxRequest;
 loadingInbox=true;
 $('contacts').setAttribute('aria-busy','true');
 try{
  const r=await api('list',{archived,page,accountId:me.id},AbortSignal.timeout(15000));
  if(requestId!==inboxRequest||document.hidden)return;
  const changed=viewArchived!==archived||inboxPage!==r.page;
  viewArchived=archived;
  inboxPage=r.page;
  $('inboxOpen').setAttribute('aria-pressed',String(!archived));
  $('archiveOpen').setAttribute('aria-pressed',String(archived));
  $('contacts').setAttribute('aria-label',archived?'Archived':'Inbox');
  unreadBadge($('archiveUnread'),r.archiveUnread);
  unreadBadge($('inboxUnread'),r.inboxUnread);
  const total=archived?r.archiveCount:r.inboxCount;
  $('inboxPages').hidden=total<=r.pageSize;
  $('inboxPrev').disabled=!inboxPage;
  $('inboxNext').disabled=(inboxPage+1)*r.pageSize>=total;
  $('inboxCount').textContent=(inboxPage*r.pageSize+1)+'–'+(inboxPage*r.pageSize+r.contacts.length)+' of '+total;
  clearTimeout(activityExpiry);
  activityExpiry=setTimeout(clearActivity,15000);
  if(changed||JSON.stringify(contacts)!==JSON.stringify(r.contacts)){
   contacts=r.contacts;
   renderContacts();
   if(changed)$('contacts').scrollTop=0;
   if(chatTarget&&!chatSaving&&!contacts.some(c=>c.username===chatTarget.username&&c.state===chatTarget.state)){
    closeChatOptions();
    inboxNotice('Your chat list changed. Choose the chat again.');
   }
  }
  $('sidebarStatus').textContent='';
  return true;
 }catch(e){
  if(requestId!==inboxRequest)return;
  clearActivity();
  $('sidebarStatus').textContent=e.status?e.message:'Couldn’t update your chats. Check your connection.';
 }finally{
  if(requestId===inboxRequest){
   loadingInbox=false;
   $('contacts').removeAttribute('aria-busy');
  }
 }
}
// Only direct text nodes belong to the message. Quotes, file cards, call
// invitations, delivery labels and placeholder strings are not search results.
function searchableNode(row){
 const m=row._message;
 if(!m||m.kind==='call'||(m.expires_at&&Date.parse(m.expires_at)<=Date.now()))return null;
 if(row.dataset.encrypted==='true'&&(row.dataset.decoded!=='true'||row.dataset.text!=='true'))return null;
 return Array.from(row.querySelector('.bubble').childNodes).find(n=>n.nodeType===3)||null;
}
function literalSearch(text){
 const query=text.trim();
 return query?new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'):null;
}
const chatSearch=(()=>{
 const box=$('history'),panel=$('chatFind'),opener=$('openFind'),field=$('findText');
 const header=opener.closest('.threadHeader'),status=$('findStatus'),more=$('findMore');
 let hits=[],selected=null,timer,session=null,working=false,earlier=false,error='',checked=new WeakMap();
 const changes=new MutationObserver(()=>queue());
 const available=()=>!panel.hidden&&!!session&&!!peer;
 function clearMarks(){
  for(const row of hits)row.classList.remove('findMatch','findCurrent');
  hits=[];
  globalThis.CSS?.highlights?.delete('baai-match');
 }
 function close(focus=false){
  changes.disconnect();
  session?.abort();session=null;
  clearTimeout(timer);clearMarks();selected=null;field.value='';status.textContent='';
  checked=new WeakMap();working=false;earlier=false;error='';more.hidden=true;
  header.hidden=false;panel.hidden=true;opener.setAttribute('aria-expanded','false');
  if(focus)opener.focus({preventScroll:true});
 }
 function open(){
  if(!peer||!panel.hidden)return;
  session=new AbortController();
  header.hidden=true;panel.hidden=false;opener.setAttribute('aria-expanded','true');
  field.placeholder='Search @'+peer;
  changes.observe(box,{subtree:true,childList:true});
  field.focus({preventScroll:true});scan();
 }
 function queue(delay=55){
  if(!available())return;
  clearTimeout(timer);timer=setTimeout(scan,delay);
 }
 function updateStatus(){
  const term=field.value.trim();
  const locked=box.querySelector('.lockedHistory,[data-decoded="failed"],[data-decoded="retry"],[data-search-locked]:not([data-decoded="true"])');
  const busy=working||earlier;
  const total=hits.length;
  const label=!term?'Search text on this device':total?(hits.indexOf(selected)+1)+' of '+total:
   busy?'Searching…':error?'Search incomplete':'No matches';
  const suffix=!term||(!total&&busy)?'':busy?' · Searching…':error?' · '+error:locked?' · Some messages unavailable':'';
  if(status.textContent!==label+suffix)status.textContent=label+suffix;
  $('findOlder').disabled=$('findNewer').disabled=total<2;
  more.hidden=!term||(!error&&!earlier&&!box.querySelector('.olderPage'));
  more.disabled=busy;
  more.textContent=error?'Retry':earlier?'Loading…':'Search earlier';
 }
 function center(){
  if(!selected?.isConnected)return;
  let rect=selected.querySelector('.bubble').getBoundingClientRect();
  const bounds=box.getBoundingClientRect();
  if(rect.height>bounds.height){
   const node=searchableNode(selected),match=node&&literalSearch(field.value)?.exec(node.data);
   if(match){
    const range=new Range();
    range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
    rect=range.getBoundingClientRect();
   }
  }
  box.scrollTop+=rect.top-bounds.top-Math.max(6,(bounds.height-rect.height)/2);
 }
 function step(delta){
  if(!hits.length)return;
  selected?.classList.remove('findCurrent');
  selected=hits[(hits.indexOf(selected)+delta+hits.length)%hits.length];
  selected.classList.add('findCurrent');
  center();updateStatus();
 }
 function scan(){
  if(!available()||document.hidden)return;
  const pattern=literalSearch(field.value);
  clearMarks();
  if(!pattern){selected=null;updateStatus();return}
  const rows=Array.from(box.querySelectorAll('.message-row[data-id]')).reverse();
  const marks=globalThis.CSS?.highlights&&globalThis.Highlight?new Highlight():null;
  const next=[];
  for(const row of rows){
   const node=searchableNode(row);
   if(node){
    pattern.lastIndex=0;
    let match=pattern.exec(node.data);
    if(!match)continue;
    hits.push(row);row.classList.add('findMatch');
    // Bound decoration work for long or repetitive messages. The whole
    // bubble is still marked on browsers without custom text highlights.
    while(marks&&match&&marks.size<1500){
     const range=new Range();
     range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
     marks.add(range);match=pattern.exec(node.data);
    }
   }else if(next.length<24&&row.dataset.encrypted==='true'&&!row.dataset.decoded&&
     !row._message?.large&&row.dataset.loading!=='true'&&checked.get(row)!==revision(row))next.push(row);
  }
  if(marks?.size)CSS.highlights.set('baai-match',marks);
  const previous=selected;
  if(!hits.includes(selected))selected=hits[0]||null;
  selected?.classList.add('findCurrent');
  if(selected&&selected!==previous)center();
  if(next.length&&currentCrypto&&!working&&!error)void openBatch(next);
  updateStatus();
 }
 function revision(row){return [row._message.edit_version,row._message.synced].join(':')}
 async function openBatch(rows){
  working=true;
  const active=session,ctx=currentCrypto,version=threadVersion;
  const batch=rows.map(row=>({row,m:row._message,rev:revision(row)}));
  const current=()=>active===session&&version===threadVersion&&ctx===currentCrypto;
  try{
   const result=await api('text_batch',{accountId:me.id,username:peer,device:ctx.local.publicKey,
    ids:rows.map(row=>row.dataset.id)},AbortSignal.any?AbortSignal.any([active.signal,AbortSignal.timeout(16000)]):AbortSignal.timeout(16000));
   if(!current())return;
   const byId=new Map(result.envelopes.map(e=>[e.id,e]));
   for(const {row,m,rev} of batch){
    if(!current()||document.hidden||!field.value.trim())break;
    if(!row.isConnected||row.dataset.decoded||row.dataset.loading==='true'||revision(row)!==rev)continue;
    const item=byId.get(m.id);
    checked.set(row,rev);
    if(!item||item.edit_version!==m.edit_version)continue;
    try{
     const value=await readDirect(ctx,m,item);
     if(!current()||!row.isConnected||row.dataset.decoded||row.dataset.loading==='true'||revision(row)!==rev)continue;
     validateRevision(value,String(m.id),m.edit_version);
     if(value?.type!=='text'||typeof value.text!=='string'||value.text.length>2000)continue;
     row.querySelector('.bubble').textContent=value.text;
     row.dataset.decoded='true';row.dataset.text='true';
     replies.attach(row,value.replyTo);reactions.decorate(row);edits.decorate(row);markReadable(row,m);
    }catch{
     // Let the ordinary message loader handle recovery if this row scrolls into view.
     if(current()&&row.isConnected&&revision(row)===rev)row.dataset.searchLocked='true';
    }
   }
  }catch(e){
   if(!current())return;
   if([401,403,404,409].includes(e.status)){close();return}
   error=e.status===429?'Try again shortly':'Check connection';
  }finally{
   if(active===session){working=false;queue(5)}
  }
 }
 more.onclick=async()=>{
  if(working||earlier)return;
  if(error&&error!=='Earlier page failed'){error='';scan();return}
  const button=box.querySelector('.olderPage');
  if(!button||button.disabled)return;
  const active=session,before=timeline?.items[0]?.id;
  earlier=true;error='';updateStatus();
  try{await button.onclick()}
  finally{
   if(active===session){
    earlier=false;
    if(timeline?.more&&timeline.items[0]?.id===before)error='Earlier page failed';
    queue(0);
   }
  }
 };
 opener.onclick=open;
 $('findClose').onclick=()=>close(true);
 $('findOlder').onclick=()=>step(1);
 $('findNewer').onclick=()=>step(-1);
 field.addEventListener('input',()=>{
  selected=null;clearMarks();error='';
  clearTimeout(timer);
  if(field.value.trim()){status.textContent='Searching…';queue(145)}else updateStatus();
 });
 panel.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  if(event.key==='Escape'){event.preventDefault();close(true)}
  else if(event.key==='Enter'&&event.target===field){
   event.preventDefault();if(hits.length)step(event.shiftKey?-1:1);else scan();
  }
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)queue(0)});
 window.addEventListener('pagehide',()=>close());
 return {close};
})();

function openThread(name){stopTyping();cancelRecording();clearEncryptedView();showTyping(false);peer=name;paintActivity($('peerActivity'),null);threadVersion++;lastSignature='';lastSeen=new Set();clearTimeout(seenTimer);$('history').replaceChildren();$('body').value='';$('threadStatus').textContent='';$('empty').hidden=true;$('thread').hidden=false;$('workspace').classList.add('chat-open');$('peer').textContent='@'+name;redMark($('peer'),contacts.find(c=>c.username===name)?.red_verified,contacts.find(c=>c.username===name)?.verification);contactProfile($('avatar'),name);$('call').href='/?to='+encodeURIComponent(name);$('audioCall').href=$('call').href+'&audio=1';renderContacts();void refreshHistory();}
$('back').onclick=()=>{stopTyping();cancelRecording();clearEncryptedView();showTyping(false);peer='';paintActivity($('peerActivity'),null);threadVersion++;clearTimeout(seenTimer);lastSeen.clear();$('workspace').classList.remove('chat-open');$('thread').hidden=true;$('empty').hidden=false;renderContacts();void refresh();};
// A reaction has its own encryption context, scoped to the message and author.
// Only a fixed-width choice index goes into the encrypted payload.
const reactionChoices=[['❤️','Love'],['👍','Like'],['😂','Laugh'],['😮','Wow'],['😢','Sad'],['🔥','Fire']];
function reactionSender(id,author){return 'reaction:'+id+':'+author}
function reactionIndex(value){
 if(value?.type!=='reaction'||!Number.isInteger(value.index)||!reactionChoices[value.index])throw Error('Invalid reaction');
 return value.index;
}
const reactions=(()=>{
 const box=$('history'),dialog=$('reactionPicker'),notice=$('reactionNotice');
 let active=null,timer;
 function close(){
  active?.button.setAttribute('aria-expanded','false');
  active=null;
  if(dialog.open)dialog.close();
 }
 function reset(){
  close();clearTimeout(timer);notice.textContent='';
 }
 function showError(message){
  clearTimeout(timer);notice.textContent=message;
  timer=setTimeout(()=>notice.textContent='',5000);
 }
 function own(row){return row._reaction?.mine?.index}
 function open(row,button){
  if(row._savingReaction)return;
  if(!currentCrypto||currentCrypto.review){showError('Check your encryption settings before reacting.');return}
  close();
  active={row,button,revision:row._reaction?.mine?.revision};
  button.setAttribute('aria-expanded','true');
  for(const [index,option] of Array.from(dialog.children).entries()){
   const selected=own(row)===index,label=reactionChoices[index][1];
   option.setAttribute('aria-pressed',String(selected));
   option.title=selected?'Remove '+label.toLowerCase()+' reaction':label;
   option.setAttribute('aria-label',option.title);
  }
  const rect=button.getBoundingClientRect();
  dialog.showModal();
  const w=dialog.offsetWidth,h=dialog.offsetHeight;
  const left=Math.max(8,Math.min(innerWidth-w-8,rect.left+rect.width/2-w/2));
  const bubbleTop=row.querySelector('.bubble').getBoundingClientRect().top;
  const top=bubbleTop>h+12?bubbleTop-h-8:Math.min(innerHeight-h-8,rect.bottom+7);
  dialog.style.left=left+'px';dialog.style.top=Math.max(6,top)+'px';
  dialog.children[own(row)??0].focus({preventScroll:true});
 }
 for(const [index,[emoji]] of reactionChoices.entries()){
  const button=document.createElement('button');
  button.type='button';button.textContent=emoji;
  button.onclick=()=>{
   const target=active;
   close();
   if(target)void change(target.row,index);
  };
  dialog.append(button);
 }
 dialog.onkeydown=e=>{
  if(!['ArrowRight','ArrowLeft'].includes(e.key))return;
  e.preventDefault();
  const buttons=Array.from(dialog.children),n=buttons.indexOf(document.activeElement);
  buttons[(n+(e.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length].focus();
 };
 dialog.oncancel=e=>{e.preventDefault();close()};
 dialog.onclick=e=>{if(e.target===dialog)close()};
 window.addEventListener('resize',close);
 box.addEventListener('scroll',()=>{if(active)close()},{passive:true});

 function decorate(row){
  const meta=row.querySelector('.meta');
  if(!meta||!row.dataset.id||meta.querySelector('.reactAction')||
   (row.dataset.encrypted==='true'&&row.dataset.decoded!=='true'))return;
  const button=document.createElement('button');
  button.type='button';button.className='reactAction';
  button.title='React';button.setAttribute('aria-label','React');
  button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-expanded','false');
  button.append($('reactMark').content.cloneNode(true));
  button.onclick=()=>open(row,button);
  meta.insertBefore(button,meta.querySelector('.messageMenu'));
  paint(row);
 }
 function paint(row){
  const button=row.querySelector('.reactAction');
  if(!button)return;
  const pending=row._savingReaction;
  const mine=pending?pending.index:own(row),other=row._reaction?.peer?.index;
  const list=[...new Set([other,mine].filter(i=>i!=null))].sort((a,b)=>a-b);
  button.disabled=!!pending;
  button.classList.toggle('hasReaction',mine!=null);
  const before=row.querySelector('.reactionList');
  const signature=[mine,other,!!pending].join('/');
  if(before?.dataset.signature===signature||(!list.length&&!before))return;
  const atEnd=box.scrollHeight-box.clientHeight-box.scrollTop<36;
  if(!list.length)before.remove();
  else{
   const group=document.createElement('div');
   group.className='reactionList';group.dataset.signature=signature;
   for(const index of list){
    const chip=document.createElement('button'),[emoji,label]=reactionChoices[index];
    const self=mine===index,both=self&&other===index;
    const who=both?'You and @'+peer:self?'You':'@'+peer;
    chip.type='button';chip.className='reactionChip';chip.disabled=!!pending;
    chip.setAttribute('aria-pressed',String(self));
    chip.title=who+' · '+label+' · '+(self?'Remove reaction':'React with '+label.toLowerCase());
    chip.setAttribute('aria-label',chip.title);
    chip.textContent=emoji;
    if(both){
     const total=document.createElement('strong');total.textContent='2';chip.append(total);
    }
    chip.onclick=()=>void change(row,index);
    group.append(chip);
   }
   if(before)before.replaceWith(group);
   else row.querySelector('.meta').before(group);
  }
  if(atEnd)box.scrollTop=box.scrollHeight;
 }
 async function change(row,index){
  const ctx=currentCrypto,version=threadVersion,name=peer,id=row.dataset.id;
  if(!name||!box.contains(row)||row._savingReaction)return;
  if(row._reaction?.mine?.waiting){showError('Loading reactions. Try again in a moment.');return}
  if(!ctx||ctx.review){showError('Check your encryption settings before reacting.');return}
  const next=own(row)===index?null:index,expected=row._reaction?.mine?.revision??null;
  row._savingReaction={index:next};paint(row);
  try{
   const signal=AbortSignal.timeout(15000);
   const result=next===null?
    await api('react',{username:name,id,expected,encrypted:null,senderId:me.id,recipientId:ctx.id},signal):
    await sendEncrypted(name,ctx,{type:'reaction',index:next},signal,{id,expected});
   if(version!==threadVersion||!box.contains(row))return;
   historyRequest++;deletionEpoch++;
   notice.textContent='';
   row._reaction??={};
   row._reaction.mine=next===null?null:{revision:result.revision,index:next};
  }catch(error){
   if(version===threadVersion&&box.contains(row))showError(error.status?error.message:'Reaction unconfirmed. Check your connection.');
  }finally{
   delete row._savingReaction;
   if(version===threadVersion&&box.contains(row)){paint(row);void refreshHistory()}
  }
 }
 async function decode(row,m,entry,slot,ctx,version){
  const actor=m.mine?me.id:ctx.id,recipient=m.mine?ctx.id:me.id;
  let value;
  try{
   if(m.copy){
    const key=await C.shared(ctx.local,ctx.local.primary);
    value=await C.open(key,...historyLabels(me.id,ctx.local.publicKey,'reaction:'+m.revision,actor,recipient),m.copy);
   }else{
    const reader=messageReader(ctx,m.mine,m.sessionSender);
    value=await C.receive(ctx.local,reader,reactionSender(m.id,actor),recipient,m.payload,m.mine);
   }
   entry.index=reactionIndex(value);
   if(threadVersion===version&&box.contains(row)&&row._reaction?.[slot]===entry)paint(row);
  }catch{
   // A missing device copy must never hide the original message.
   entry.failed=ctx;entry.synced=!!m.copy;
  }
 }
 function sync(page){
  if(!Array.isArray(page.reactions)||!currentCrypto)return;
  const scanned=new Set([...page.messages.map(m=>m.id),...(page.checked||[])]);
  const byId=new Map();
  for(const item of page.reactions){
   if(!byId.has(item.id))byId.set(item.id,{});
   byId.get(item.id)[item.mine?'mine':'peer']=item;
  }
  for(const row of box.querySelectorAll('.message-row[data-id]')){
   const id=row.dataset.id;
   if(!scanned.has(id)||(!row._reaction&&!byId.has(id)))continue;
   const state=row._reaction??={};
   for(const slot of ['mine','peer']){
    const m=byId.get(id)?.[slot],prev=state[slot];
    if(!m){state[slot]=null;continue}
    if(prev?.revision===m.revision&&!prev.waiting){
     if(!prev.failed||(prev.failed===currentCrypto&&prev.synced===m.synced))continue;
    }
    if(!m.copy&&!m.payload){state[slot]={revision:m.revision,waiting:true};continue}
    const entry=state[slot]={revision:m.revision};
    void decode(row,m,entry,slot,currentCrypto,threadVersion);
   }
   if(active?.row===row&&active.revision!==state.mine?.revision)close();
   paint(row);
  }
 }
 async function page(params){
  const known=[];
  for(const row of box.querySelectorAll('.message-row[data-id]')){
   for(const record of Object.values(row._reaction||{})){
    if(record&&(record.index!=null||record.failed===currentCrypto))known.push(record.revision);
   }
  }
  const result=await api('history',{...params,reactions:known.slice(-1224)});
  result.checked=params.known;
  return result;
 }
 return {decorate,sync,page,reset,discard(row){if(active?.row===row)close();delete row._reaction}};
})();

// Keep only a reference inside the encrypted envelope. A quote always comes
// from the current viewer's copy of the original, never from the sender.
function withReply(value,reply){
 return reply?{...value,replyTo:reply.id}:value;
}
function earlierReplyId(id,own){
 return typeof id==='string'&&/^[1-9][0-9]{0,18}$/.test(id)&&
  (id.length<own.length||(id.length===own.length&&id<own));
}
const replies=(()=>{
 const history=$('history'),bar=$('replyBar'),field=$('body');
 let selected=null,gesture=null,queued=false;
 const readable=row=>row.dataset.encrypted!=='true'||row.dataset.decoded==='true';
 const author=row=>row.classList.contains('mine')?'You':'@'+peer;
 const earlier=id=>!!timeline?.more&&!!timeline.items.length&&earlierReplyId(id,String(timeline.items[0].id));
 function clear(){
  selected=null;bar.hidden=true;
  $('replyAuthor').textContent='';$('replyPreview').textContent='';
 }
 function choose(row){
  if(!peer||!currentCrypto||!history.contains(row)||!readable(row))return;
  selected={id:row.dataset.id};
  $('replyAuthor').textContent='Replying to '+(row.classList.contains('mine')?'yourself':author(row));
  $('replyPreview').textContent=deletionPreview(row);
  const atEnd=history.scrollHeight-history.scrollTop-history.clientHeight<50;
  bar.hidden=false;
  field.focus({preventScroll:true});
  if(atEnd)history.scrollTop=history.scrollHeight;
 }
 $('replyCancel').onclick=()=>{clear();field.focus({preventScroll:true})};
 $('thread').addEventListener('keydown',e=>{
  if(e.key==='Escape'&&selected&&!e.isComposing){e.preventDefault();clear()}
 });
 function decorate(row){
  const meta=row.querySelector('.meta');
  if(!readable(row)||!meta||meta.querySelector('.replyAction'))return;
  const button=document.createElement('button');
  button.type='button';button.className='replyAction';
  button.setAttribute('aria-label','Reply');button.title='Reply';
  button.append($('replyMark').content.cloneNode(true));
  button.onclick=()=>choose(row);
  meta.insertBefore(button,meta.querySelector('.messageMenu'));
 }
 async function jump(quote,id){
  const version=threadVersion;
  const original=()=>history.querySelector('.message-row[data-id="'+id+'"]');
  // Load only a few pages per tap, even for an untrusted reference.
  for(let i=0;i<5&&!original()&&earlier(id);i++){
   const button=history.querySelector('.olderPage');
   if(!button||button.disabled)return;
   const before=timeline.items[0].id;
   await button.onclick();
   if(version!==threadVersion||!quote.isConnected||timeline?.items[0]?.id===before)return;
  }
  const target=original();
  if(!target)return;
  target.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  target.classList.add('replyTarget');
  clearTimeout(target._highlight);
  target._highlight=setTimeout(()=>target.classList.remove('replyTarget'),1600);
 }
 function refresh(){
  if(queued)return;
  queued=true;
  queueMicrotask(()=>{
   queued=false;
   const quotes=history.querySelectorAll('.replyQuote');
   if(selected){
    const source=history.querySelector('.message-row[data-id="'+selected.id+'"]');
    if(source){
     const preview=deletionPreview(source);
     if($('replyPreview').textContent!==preview)$('replyPreview').textContent=preview;
    }
   }
   if(!quotes.length)return;
   const rows=new Map(Array.from(history.querySelectorAll('.message-row[data-id]'),r=>[r.dataset.id,r]));
   for(const quote of quotes){
    const id=quote.dataset.original,row=rows.get(id);
    const available=!!row||earlier(id);
    const title=row?author(row):'Reply';
    const preview=row?(readable(row)?deletionPreview(row):'View original message'):
     available?'View earlier message':'Message unavailable';
    quote.disabled=!available;
    if(quote.firstChild.textContent!==title)quote.firstChild.textContent=title;
    if(quote.lastChild.textContent!==preview)quote.lastChild.textContent=preview;
   }
  });
 }
 function attach(row,id){
  decorate(row);
  if(earlierReplyId(id,row.dataset.id)){
   const quote=document.createElement('button');
   quote.type='button';quote.className='replyQuote';quote.dataset.original=id;
   quote.append(document.createElement('strong'),document.createElement('span'));
   quote.onclick=()=>void jump(quote,id);
   row.querySelector('.bubble').prepend(quote);
  }
  refresh();
 }
 function endGesture(){
  if(!gesture)return;
  gesture.bubble.style.removeProperty('transform');
  gesture.bubble.classList.remove('replySwipe','replyReady');
  gesture=null;
 }
 history.addEventListener('pointerdown',e=>{
  endGesture();
  if(!e.isPrimary||e.pointerType==='mouse'||e.clientX<22||
   e.target.closest('button,a,input,video,audio,textarea'))return;
  const bubble=e.target.closest('.bubble'),row=bubble?.closest('.message-row[data-id]');
  if(!row||!readable(row))return;
  gesture={bubble,row,pointer:e.pointerId,x:e.clientX,y:e.clientY,ready:false};
 });
 history.addEventListener('pointermove',e=>{
  if(!gesture||gesture.pointer!==e.pointerId)return;
  const g=gesture,dx=e.clientX-g.x,dy=Math.abs(e.clientY-g.y);
  if(dx< -6||dy>Math.max(9,dx*.7)){endGesture();return}
  if(dx<7&&!g.bubble.classList.contains('replySwipe'))return;
  g.ready=dx>=52;
  g.bubble.classList.add('replySwipe');
  g.bubble.classList.toggle('replyReady',g.ready);
  g.bubble.style.transform='translateX('+Math.max(0,Math.min(dx*.65,46))+'px)';
 });
 history.addEventListener('pointerup',e=>{
  const g=gesture;
  if(!g||g.pointer!==e.pointerId)return;
  endGesture();
  if(g.ready&&e.clientX-g.x>=52&&Math.abs(e.clientY-g.y)<(e.clientX-g.x)*.7)choose(g.row);
 });
 history.addEventListener('pointercancel',endGesture);
 history.addEventListener('lostpointercapture',endGesture);
 return {current:()=>selected,decorate,attach,refresh,
  finish(reply){if(reply&&selected===reply)clear()},
  discard(row){if(selected?.id===row.dataset.id)clear();if(gesture?.row===row)endGesture();refresh()},
  reset(){endGesture();clear()}
 };
})();

// Only the sender can edit, and only within 15 minutes of the original send.
// The dialog has a separate draft. Never overwrite the ordinary composer.
const edits=(()=>{
 const dialog=$('editDialog'),form=$('editForm'),input=$('editText'),save=$('editSave');
 let target=null,timer,clockOffset=0;
 function remaining(m){return Date.parse(m.created_at)+900000-Date.now()-clockOffset}
 function allowed(row){
  const m=row._message;
  return m?.mine&&Number.isInteger(m.edit_version)&&row.dataset.decoded==='true'&&
   row.dataset.text==='true'&&remaining(m)>0;
 }
 function close(){
  clearInterval(timer);
  target?.button.setAttribute('aria-expanded','false');
  target=null;
  if(dialog.open)dialog.close();
  input.value='';$('editExcerpt').textContent='';$('editError').textContent='';
 }
 function state(){
  if(!target)return;
  const {row,expected,busy,original}=target;
  const left=Math.ceil(remaining(row._message)/1000);
  const changed=row._message.edit_version!==expected;
  const invalid=target.invalid||changed||left<=0;
  $('editTime').textContent=left>0?Math.floor(left/60)+':'+String(left%60).padStart(2,'0')+' left to edit':'Editing time expired';
  $('editCount').textContent=input.value.length+' / 2,000';
  if(invalid&&!busy){
   $('editError').hidden=false;
   $('editError').textContent=target.invalid||(changed?'Edited on another device. Reopen this message to see the latest version.':'The 15-minute editing window has closed.');
  }
  save.disabled=!!(invalid||busy||!input.value.trim()||input.value.trim()===original);
  save.textContent=busy?'Saving…':'Save changes';
  input.readOnly=!!busy;
  $('editCancel').disabled=$('editClose').disabled=!!busy;
  $('editStart').disabled=!!invalid;
 }
 function open(row,button,remove){
  if(!allowed(row)){remove();return}
  const bubble=row.querySelector('.bubble');
  const original=Array.from(bubble.childNodes).find(n=>n.nodeType===3)?.textContent;
  if(!original){remove();return}
  const id=row.dataset.id,replyTo=bubble.querySelector('.replyQuote')?.dataset.original;
  target={row,button,id,remove,original,replyTo,expected:row._message.edit_version,version:threadVersion,name:peer};
  $('editTitle').textContent='Message options';
  $('editOptions').hidden=false;form.hidden=true;
  $('editExcerpt').textContent=deletionPreview(row);
  $('editError').hidden=true;input.value=original;
  button.setAttribute('aria-expanded','true');
  state();timer=setInterval(state,1000);
  dialog.showModal();$('editStart').focus({preventScroll:true});
 }
 $('editStart').onclick=()=>{
  if(!target)return;
  $('editOptions').hidden=true;form.hidden=false;
  $('editTitle').textContent='Edit message';state();
  input.focus();input.setSelectionRange(input.value.length,input.value.length);
 };
 $('editDelete').onclick=()=>{const action=target?.remove;close();action?.()};
 $('editClose').onclick=$('editCancel').onclick=close;
 dialog.oncancel=e=>{e.preventDefault();if(!target?.busy)close()};
 dialog.onclick=e=>{if(e.target===dialog&&!target?.busy)close()};
 input.oninput=()=>{if(target&&!target.invalid)$('editError').hidden=true;state()};
 input.onkeydown=e=>{
  if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();form.requestSubmit()}
 };
 form.onsubmit=async event=>{
  event.preventDefault();
  const current=target,ctx=currentCrypto;
  if(!current||current.busy||current.version!==threadVersion||!current.row.isConnected)return;
  state();if(save.disabled)return;
  const {id,expected,row,replyTo,name}=current;
  const value={type:'text',text:input.value.trim(),edit:{id,version:expected+1}};
  if(replyTo)value.replyTo=replyTo;
  current.busy=true;$('editError').hidden=true;state();
  try{
   const result=await sendEncrypted(name,ctx,value,AbortSignal.timeout(20000),null,{id,expected});
   if(current!==target)return;
   const m=result.message;
   if(m?.id!==id||m.edit_version!==expected+1)throw Error('Missing edit confirmation');
   historyRequest++;deletionEpoch++;
   if(row._message.edit_version<=m.edit_version){
    Object.assign(row._message,m,{synced:false});
    row.dataset.decoded='true';
    row.querySelector('.bubble').textContent=value.text;
    replies.attach(row,replyTo);decorate(row);
   }
   close();void refreshHistory();
  }catch(error){
   if(current!==target)return;
   current.busy=false;
   const message=error.status?error.message:'Save unconfirmed. Check your connection and the latest message.';
   if([404,409,410].includes(error.status))current.invalid=message;
   $('editError').textContent=message;$('editError').hidden=false;
   state();void refreshHistory();
  }
 };
 function decorate(row){
  const m=row._message,button=row.querySelector('.messageMenu');
  if(!m||!button)return;
  const canEdit=allowed(row),title=canEdit?'Message options':'Delete message';
  if(button.title!==title){
   button.title=title;
   button.setAttribute('aria-label',title+', '+row.querySelector('time').textContent);
   button.setAttribute('aria-controls',canEdit?'editDialog':'deleteDialog');
  }
  if(m.edit_version>0&&row.dataset.decoded==='true'&&!row.querySelector('.editLabel')){
   const label=document.createElement('span');
   label.className='editLabel';label.textContent='Edited';
   row.querySelector('.bubble').append(label);
  }
 }
 function reconcile(row,m){
  const prev=row._message?.edit_version||0;
  if(prev>0&&prev>(m.edit_version||0))m.edit_version=prev;
  if(!(m.edit_version>prev))return;
  if(target?.row===row&&!target.busy&&form.hidden)close();
  if(deletion?.row===row&&!deletion.busy)closeDelete();
  row.classList.remove('priorDevice');
  delete row.dataset.decoded;delete row.dataset.text;delete row.dataset.retries;
  row.querySelector('.bubble').textContent='Opening edit…';
  row.querySelector('.replyAction')?.remove();row.querySelector('.reactAction')?.remove();
  row.querySelector('.reactionList')?.remove();
 }
 return {open,close,decorate,reconcile,discard(row){if(target?.row===row)close()},
  clock(time){if(Number.isFinite(Date.parse(time)))clockOffset=Date.parse(time)-Date.now()}};
})();

const deleteDialog=$('deleteDialog'),deleteForm=$('deleteForm');
let deletion=null,deletionEpoch=0;
// Preview only what is already readable in this chat. Never fetch an attachment
// or clone controls, object URLs or markup into the confirmation dialog.
function deletionPreview(row){
 const bubble=row.querySelector('.bubble');
 if(row.dataset.encrypted==='true'&&row.dataset.decoded!=='true'){
  return row._message?.large?'Encrypted attachment':'Encrypted message';
 }
 const file=bubble.querySelector('.fileCard strong');
 if(file)return file.textContent;
 if(bubble.querySelector('audio'))return 'Voice message';
 if(row._message?.kind==='call')return 'Call invitation';
 const text=Array.from(bubble.childNodes).find(n=>n.nodeType===3)?.textContent?.trim()||'Message';
 return text.length>160?text.slice(0,159)+'…':text;
}
function addMessageMenu(row,m,meta){
 if(!m.id||meta.querySelector('.messageMenu'))return;
 const button=document.createElement('button');
 button.type='button';button.className='messageMenu';
 button.title='Delete message';
 button.setAttribute('aria-label','Delete message, '+meta.querySelector('time').textContent);
 button.setAttribute('aria-haspopup','dialog');
 button.setAttribute('aria-controls','deleteDialog');
 const remove=()=>{
  if(!row.isConnected||deleteDialog.open||!peer)return;
  deletion={id:row.dataset.id,version:threadVersion,name:peer,mine:m.mine,row,button};
  deleteForm.reset();
  $('deleteAuthor').textContent=m.mine?'You':'@'+peer;
  $('deleteTime').textContent=meta.querySelector('time').textContent;
  $('deletePreview').textContent=deletionPreview(row);
  $('deleteChoices').hidden=!m.mine;
  $('deleteReceived').hidden=m.mine;
  $('deleteReceived').textContent=m.mine?'':'This message will disappear from all your devices. @'+peer+' will still see it.';
  $('deleteError').hidden=true;
  deleting(false);
  button.setAttribute('aria-expanded','true');
  deleteDialog.showModal();
  deleteDialog.scrollTop=0;
 };
 button.onclick=()=>edits.open(row,button,remove);
 meta.append(button);
}
function updateDeleteAction(){
 if(!deletion)return;
 const everyone=deletion.mine&&deleteForm.elements.scope.value==='everyone';
 $('deleteHint').textContent=everyone?'Saved copies may remain.':'This can’t be undone.';
 $('deleteConfirm').textContent=deletion.busy?'Deleting…':everyone?'Delete for everyone':'Delete for me';
}
deleteForm.onchange=updateDeleteAction;
function deleting(busy){
 deletion.busy=busy;
 for(const control of deleteForm.elements)control.disabled=busy||(control.value==='everyone'&&!deletion.mine);
 deleteForm.setAttribute('aria-busy',String(busy));
 updateDeleteAction();
}
function closeDelete(){
 deletion?.button.setAttribute('aria-expanded','false');
 deletion=null;
 if(deleteDialog.open)deleteDialog.close();
 for(const id of ['deletePreview','deleteAuthor','deleteTime','deleteReceived'])$(id).textContent='';
}
$('deleteCancel').onclick=closeDelete;
deleteDialog.oncancel=e=>{e.preventDefault();if(!deletion?.busy)closeDelete()};
deleteDialog.onclick=e=>{if(e.target===deleteDialog&&!deletion?.busy)closeDelete()};
function discardMessage(row){
 if(deletion?.row===row)closeDelete();
 edits.discard(row);replies.discard(row);reactions.discard(row);
 lastSeen.delete(row.dataset.id);
 for(const media of row.querySelectorAll('audio,video'))media.pause();
 BaaiFiles.release(row,urls);
 row.remove();
}
deleteForm.onsubmit=async e=>{
 e.preventDefault();
 const target=deletion,scope=deleteForm.elements.scope.value;
 if(!target||target.busy)return;
 if(!target.row.isConnected||target.version!==threadVersion||target.name!==peer){closeDelete();return}
 if(scope!=='me'&&!(target.mine&&scope==='everyone'))return;
 deleting(true);$('deleteError').hidden=true;
 try{
  await api('delete',{accountId:me.id,username:target.name,id:target.id,scope},AbortSignal.timeout(18000));
  if(target.version===threadVersion&&target.name===peer){
   // Discard polls and older pages that started before this deletion.
   historyRequest++;deletionEpoch++;
   if(timeline)timeline.items=timeline.items.filter(m=>m.id!==target.id);
   discardMessage(target.row);
   if(!pendingText&&!$('history').querySelector('.message-row'))renderHistory([]);
  }
  void refresh();
 }catch(error){
  if(target!==deletion)return;
  deleting(false);
  $('deleteError').textContent=error.status?error.message:'Couldn’t confirm deletion. Check your connection and try again.';
  $('deleteError').hidden=false;
  void refresh();
 }
};

// The latest 100 are replaced on each ordinary poll. When reading older pages,
// also check a rotating, bounded set of previously loaded IDs for removals.
function loadedMessageIds(){
 if(!timeline?.expanded||!timeline.items.length)return;
 const start=timeline.cursor||0,items=timeline.items.slice(start,start+512);
 timeline.cursor=start+items.length>=timeline.items.length?0:start+items.length;
 return items.map(m=>m.id);
}
function receipt(row,m){const meta=row.querySelector('.meta');if(!meta)return;addMessageMenu(row,m,meta);replies.decorate(row);reactions.decorate(row);edits.decorate(row);if(!m.mine)return;let ticks=meta.querySelector('.ticks');if(!ticks){ticks=document.createElement('span');ticks.className='ticks';ticks.textContent='✓✓';ticks.setAttribute('role','img');meta.append(ticks);}ticks.classList.toggle('seen',!!m.read_at);ticks.setAttribute('aria-label',m.read_at?'Seen by recipient':'Sent');ticks.title=m.read_at?'Seen at '+new Date(m.read_at).toLocaleString():'Sent';let seen=meta.querySelector('.seen-label');if(m.read_at&&!seen){seen=document.createElement('span');seen.className='seen-label';seen.textContent='Seen';meta.append(seen);}}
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
 box.replaceChildren();showBrowserStatus(box,info.role);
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
async function decryptRow(row,m,version){if(!currentCrypto||row.dataset.loading==='true'||row.dataset.decoded==='true'||pendingDecrypt>=3)return;const ctx=currentCrypto;row.dataset.loading='true';pendingDecrypt++;const bubble=row.querySelector('.bubble');try{const r=await api('payload',{id:String(m.id),device:ctx.local.publicKey},AbortSignal.timeout(18000));const value=await readDirect(ctx,m,r);
 if(version!==threadVersion||!row.isConnected||row._message?.edit_version!==m.edit_version)return;
 if(r.edit_version!==m.edit_version){void refreshHistory();return}
 validateRevision(value,String(m.id),m.edit_version);
 if(value.type==='text'&&typeof value.text==='string'&&value.text.length<=2000){row.dataset.text='true';bubble.textContent=value.text;}else if(value.type==='voice'&&validMime(value.mime)&&typeof value.data==='string'&&value.data.length<=470000){const bytes=C.un64(value.data);if(bytes.length>350000)throw Error('Voice message is too large');const url=URL.createObjectURL(new Blob([bytes],{type:value.mime}));urls.add(url);bubble.replaceChildren(document.createTextNode('Voice message'));const audio=document.createElement('audio');audio.controls=true;audio.preload='metadata';audio.src=url;bubble.append(audio);}else if(value.type==='attachment'){bubble.replaceChildren();BaaiFiles.render(value,bubble,urls);}else throw Error('Unsupported encrypted message');row.dataset.decoded='true';replies.attach(row,value.replyTo);reactions.decorate(row);edits.decorate(row);markReadable(row,m);}catch(e){if(version===threadVersion&&row.isConnected&&row._message?.edit_version===m.edit_version){if(e.message==='Earlier device'){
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
 if(page.self?.server_time)edits.clock(page.self.server_time);
 const box=$('history');
 const anchor=older?box.querySelector('.message-row'):null;
 const top=anchor?.getBoundingClientRect().top;
 const expanded=older||timeline?.expanded;
 if(!expanded)timeline={items:page.messages,more:page.hasMore};
 else{
  const unique=new Map(timeline.items.map(m=>[m.id,m]));
  if(page.missing?.length){
   deletionEpoch++;
   for(const id of page.missing)unique.delete(id);
  }
  // The current page is authoritative within its range, even when a
  // deletion comes in while a load-earlier request is in flight.
  if(!older){
   const first=page.messages[0]?.id;
   for(const id of unique.keys()){
    if(!page.hasMore||!first||id.length>first.length||(id.length===first.length&&id>=first))unique.delete(id);
   }
  }
  for(const m of page.messages)unique.set(m.id,m);
  for(const {id,edit_version} of page.edits||[]){
   const old=unique.get(id);
   if(old&&edit_version>(old.edit_version||0))unique.set(id,{...old,edit_version,synced:false});
  }
  const items=[...unique.values()].filter(m=>!m.expires_at||Date.parse(m.expires_at)>Date.now())
   .sort((a,b)=>a.id.length-b.id.length||a.id.localeCompare(b.id));
  timeline={items,more:older?page.hasMore:timeline.more&&page.hasMore,expanded:true,cursor:timeline.cursor};
 }
 renderHistory(timeline.items);
 if(page.reactions)reactions.sync(page);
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
    const version=threadVersion,epoch=deletionEpoch;
    button.disabled=true;
    try{
     const next=await reactions.page({username:peer,device:browserIdentity.publicKey,before:timeline.items[0].id});
     if(threadVersion===version&&epoch===deletionEpoch&&button.isConnected&&timeline&&!next.self.removed)updateTimeline(next,true);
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
   edits.close();replies.reset();reactions.reset();box.replaceChildren(locked);lastSignature='';
  }
  items=items.filter(m=>!m.encrypted);
  if(!items.length){
   for(const row of box.querySelectorAll('.message-row[data-id]'))discardMessage(row);
   return;
  }
 }else box.querySelector('.lockedHistory')?.remove();
 const first=!lastSignature;const atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<100;const oldScroll=box.scrollTop;const existing=new Map(Array.from(box.querySelectorAll('.message-row')).map(row=>[row.dataset.id,row]));for(const el of box.querySelectorAll('.empty-message'))el.remove();const ids=new Set(items.map(m=>String(m.id)));for(const [id,row] of existing)if(id&&!ids.has(id))discardMessage(row);
 for(const m of items){const id=String(m.id);let row=existing.get(id);if(row&&row.isConnected){
  edits.reconcile(row,m);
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
 const meta=document.createElement('div');meta.className='meta';const time=document.createElement('time');time.textContent=new Date(m.created_at).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});meta.append(time);
 if(m.expires_at){
  const expiry=document.createElement('span'),date=new Date(m.expires_at);
  expiry.className='dmExpiry';expiry.textContent='Expires '+date.toLocaleDateString(undefined,{month:'short',day:'numeric'});
  expiry.title='Expires '+date.toLocaleString();expiry.setAttribute('aria-label',expiry.title);
  meta.append(expiry);
 }
 row.append(bubble,meta);receipt(row,m);box.append(row);if(!m.encrypted)markReadable(row,m);}
 if(!items.length){const p=document.createElement('p');p.className='empty-message';p.textContent='No messages yet. Say hello.';box.append(p);}replies.refresh();lastSignature=items.map(x=>x.id).join(',');box.scrollTop=first||atBottom?box.scrollHeight:oldScroll;hydrateVisible();scheduleSeen();}
function scheduleSeen(){clearTimeout(seenTimer);if(!peer||document.hidden||!document.hasFocus())return;seenTimer=setTimeout(markSeen,550);}
async function markSeen(){if(seenBusy||!peer||document.hidden||!document.hasFocus()||$('thread').hidden)return;const box=$('history'),rect=box.getBoundingClientRect();if(rect.height<=0)return;const ids=Array.from(box.querySelectorAll('[data-unread=true]')).filter(row=>{const r=row.getBoundingClientRect();const visible=Math.min(r.bottom,rect.bottom)-Math.max(r.top,rect.top);return visible>Math.min(r.height*0.25,24)&&!lastSeen.has(row.dataset.id);}).map(row=>row.dataset.id).slice(0,100);if(!ids.length)return;seenBusy=true;const version=threadVersion,name=peer;try{await api('seen',{username:name,ids});if(version===threadVersion){ids.forEach(id=>lastSeen.add(id));for(const row of box.querySelectorAll('[data-unread=true]'))if(lastSeen.has(row.dataset.id))row.removeAttribute('data-unread');void refresh();}}catch{}finally{seenBusy=false;}}
$('history').addEventListener('scroll',()=>{scheduleSeen();hydrateVisible();},{passive:true});window.addEventListener('focus',()=>{scheduleSeen();void refresh();});document.addEventListener('visibilitychange',()=>{if(!document.hidden){scheduleSeen();void refresh();}else{clearTimeout(seenTimer);stopTyping();showTyping(false);}});
async function refreshHistory(){
 // A poll started before the send may still contain the previous conversation.
 if(!peer||document.hidden||pendingText?.version===threadVersion)return;
 const version=threadVersion,name=peer,requestId=++historyRequest;
 try{
 const r=await reactions.page({username:name,device:browserIdentity?.publicKey,known:loadedMessageIds()});
 if(version!==threadVersion||requestId!==historyRequest)return;
 paintActivity($('peerActivity'),document.hidden?null:r.contact.activity);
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
 if([401,403,404].includes(e.status))chatSearch.close();
 paintActivity($('peerActivity'),null);
 historyError=e.message||'Couldn’t load this conversation.';
 if(!currentCrypto)encryptionLabel();
 $('threadStatus').textContent=sendError||(currentCrypto?historyError:'');
}}}
async function refresh(){
 if(polling||document.hidden||!me)return;
 polling=true;
 try{
  if(!loadingInbox&&await loadInbox(viewArchived,inboxPage))await refreshHistory();
 }finally{polling=false}
}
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
 row.dataset.text='true';row._message={...message,mine:true,encrypted:true};
 receipt(row,row._message);
 $('history').scrollTop=$('history').scrollHeight;
}
$('composer').onsubmit=async e=>{
 e.preventDefault();
 if(!peer||sendBusy)return;
 const input=$('body'),draft=input.value,text=draft.trim();
 if(!text){input.focus();return}
 if(!currentCrypto||currentCrypto.review){encryptionLabel();$('linkHere').click();return}
 const name=peer,version=threadVersion,ctx=currentCrypto,reply=replies.current();
 stopTyping();sendBusy=true;sendError='';$('threadStatus').textContent='';
 historyRequest++;
 const row=sendingRow(text);
 pendingText={version};encryptionLabel();
 const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),25000);
 try{
  const {message}=await sendEncrypted(name,ctx,withReply({type:'text',text},reply),controller.signal);
  if(!message?.id)throw Error('Missing confirmation');
  if(version!==threadVersion)return;
  confirmText(row,message);
  replies.attach(row,reply?.id);replies.finish(reply);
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
  const ctx=currentCrypto,name=peer,version=threadVersion,reply=replies.current();
  sendBusy=true;encryptionLabel();
  try{await sendEncrypted(name,ctx,withReply(value,reply));if(version===threadVersion){replies.finish(reply);await refreshHistory();$('history').scrollTop=$('history').scrollHeight;}await refresh();}
  finally{sendBusy=false;encryptionLabel();}
 }
});
(async()=>{try{const r=await request('/api/account','me');me=r.user;if(!me){$('loginNeeded').hidden=false;window.bcAuthNavigation.requireSignIn();return;}window.rtAccount(me);redMark($('identity'),me.red_verified,me.verification);await registerBrowser();$('workspace').hidden=false;renderContacts();await refresh();const requested=new URLSearchParams(location.search).get('to');if(requested&&/^[a-z0-9_]{3,32}$/.test(requested)){try{const result=await api('find',{username:requested});openThread(result.contact.username);}catch(e){$('sidebarStatus').textContent=e.message;}}watchMessages();}catch{$('loginNeeded').hidden=false;}})();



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

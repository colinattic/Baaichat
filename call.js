'use strict';
const $=id=>document.getElementById(id);
const inviteRoom=location.hash.slice(1),targetParam=new URLSearchParams(location.search).get('to'),callTarget=/^[a-z0-9_]{3,32}$/i.test(targetParam||'')?targetParam:null;
const audioOnly=!!(inviteRoom||callTarget)&&new URLSearchParams(location.search).get('audio')==='1';
let stream,pc,session,active=false,timer,ice=[],generation=0;
const say=s=>$('status').textContent=s;
const security=document.createElement('details');
security.id='callSecurity';security.hidden=true;
const summary=document.createElement('summary');summary.textContent='Encrypted call · Verify security code';
const code=document.createElement('p');code.id='securityCode';code.setAttribute('role','status');
const help=document.createElement('p');help.className='note';help.textContent='Compare every group of this code with your contact through a separate trusted channel or in person. Do not compare it only inside this call. If the codes differ, end the call.';
const label=document.createElement('label');const checked=document.createElement('input');checked.type='checkbox';checked.id='securityCompared';label.append(checked,document.createTextNode(' I compared the matching codes'));
security.append(summary,code,help,label);$('callDetails').append(security);
function clearSecurity(){security.hidden=true;security.open=false;checked.checked=false;checked.disabled=true;code.textContent='';summary.textContent='Encrypted call · Verify security code';}
function fingerprint(sdp){const list=[...new Set(Array.from((sdp||'').matchAll(/^a=fingerprint:sha-256\s+([0-9a-f:]+)\s*$/gim),m=>m[1].replace(/:/g,'').toLowerCase()))];return list.length===1&&/^[0-9a-f]{64}$/.test(list[0])?list[0]:null;}
async function callCode(local,remote,room){
  if(!local||!remote||local===remote||!room)throw Error('Missing call fingerprint');
  const data=new TextEncoder().encode('BaaiChat call verification v1|'+room+'|'+[local,remote].sort().join('|'));
  const hash=await crypto.subtle.digest('SHA-256',data);
  return Array.from(new Uint8Array(hash).slice(0,10),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{4}/g).join(' ');
}
async function showSecurity(peer,id){
  clearSecurity();
  try{
    const local=fingerprint(peer.localDescription?.sdp),remote=fingerprint(peer.remoteDescription?.sdp);
    const value=await callCode(local,remote,session?.room);
    if(peer!==pc||id!==generation||peer.connectionState!=='connected')return;
    code.textContent=value;checked.disabled=false;security.hidden=false;
  }catch{if(peer===pc&&id===generation&&peer.connectionState==='connected'){code.textContent='Verification code unavailable on this device.';security.hidden=false;}}
}
checked.onchange=()=>{summary.textContent=checked.checked?'Encrypted call · Code compared on this device':'Encrypted call · Verify security code';};
let connectedAt=0;
const clock=()=>{
 const seconds=Math.floor((Date.now()-connectedAt)/1000);
 $('elapsed').textContent=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
};
setInterval(()=>{if(connectedAt)clock();},1000);
const stage=document.querySelector('.stage'),preview=document.querySelector('.selfView');
function connected(on){
 stage.classList.toggle('connected',on);if(audioOnly&&on)$('callHint').textContent='Audio call in progress';if(on)$('invite').hidden=true;
 if(on){if(!connectedAt)connectedAt=Date.now();clock();}
 $('elapsed').hidden=!on;
}
const enable=x=>{
 stage.classList.toggle('inCall',x);preview.hidden=true;
 if(!x){$('resumeAudio').hidden=true;connectedAt=0;connected(false);}
 for(const key of ['mic','cam'])$(key).setAttribute('aria-pressed','false');
 $('callHint').textContent=x?'Waiting for the other person…':inviteRoom?'Join your private invitation.':callTarget?audioOnly?'Direct audio call':'Direct video call':'Start a call and share your private link.';
$('start').disabled=x;for(const id of ['mic','cam','end'])$(id).disabled=!x;$('mic').textContent='Mute mic';$('cam').textContent='Turn camera off';};
async function api(action,extra={}){const res=await fetch('/api/call',{method:'POST',keepalive:action==='leave',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...(session||{}),...extra}),cache:'no-store'});const data=await res.json();if(!res.ok)throw Error(data.error||'Call service error');return data;}
function setup(iceServers){pc=new RTCPeerConnection({iceServers});for(const t of stream.getTracks())pc.addTrack(t,stream);
pc.ontrack=e=>{
 if(e.target!==pc)return;
 const media=$('remote');
 media.srcObject=e.streams[0];
 media.play().catch(err=>{if(err.name==='NotAllowedError'&&media.srcObject)$('resumeAudio').hidden=false;});
};
pc.onicecandidate=e=>{if(e.candidate&&active)api('signal',{kind:'ice',payload:e.candidate.toJSON()}).catch(()=>say('Connection interrupted'));};
const peer=pc,id=generation;peer.onconnectionstatechange=()=>{if(pc!==peer||id!==generation)return;if(peer.connectionState==='connected'){connected(true);say('Connected');void showSecurity(peer,id);}else{connected(false);clearSecurity();if(peer.connectionState==='failed')say('Connection failed. End the call and try a new invitation.');else if(peer.connectionState==='disconnected')say('Connection interrupted…');}};}
async function signal(kind,payload){await api('signal',{kind,payload});}
async function remoteDescription(desc){await pc.setRemoteDescription(desc);for(const c of ice)await pc.addIceCandidate(c);ice=[];}
async function tick(id){if(!active||id!==generation)return;try{const result=await api('poll');if(!active||id!==generation)return;for(const e of result.events){if(e.kind==='declined'||e.kind==='unanswered'){await stop(false,e.kind==='declined'?'Call declined':'No answer');return;}if(e.kind==='bye'){await stop(false,'Your guest left the call');return;}if(e.kind==='ready'&&session.role===0){const offer=await pc.createOffer();await pc.setLocalDescription(offer);await signal('offer',pc.localDescription.toJSON());say('Connecting…');}
if(e.kind==='offer'&&session.role===1){await remoteDescription(e.payload);const ans=await pc.createAnswer();await pc.setLocalDescription(ans);await signal('answer',pc.localDescription.toJSON());}
if(e.kind==='answer'&&session.role===0)await remoteDescription(e.payload);
if(e.kind==='ice'){if(pc.remoteDescription)await pc.addIceCandidate(e.payload);else ice.push(e.payload);}}
if(result.closed){await stop(false,'Call ended');return;}timer=setTimeout(()=>tick(id),350);}
catch(e){if(id===generation)await stop(false,e.message);}}
async function start(){
 if($('start').disabled)return;
 enable(true);say(audioOnly?'Requesting microphone…':'Requesting camera and microphone…');
const id=++generation;try{const capture=await navigator.mediaDevices.getUserMedia({video:!audioOnly,audio:true});if(id!==generation){capture.getTracks().forEach(t=>t.stop());return;}stream=capture;$('local').srcObject=stream;preview.hidden=audioOnly;const {iceServers,...newSession}=await api(inviteRoom?'join':'create',inviteRoom?{room:inviteRoom,audio:audioOnly}:callTarget?{to:callTarget,audio:audioOnly}:{});if(id!==generation){fetch('/api/call',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'leave',...newSession})}).catch(()=>{});return;}session=newSession;active=true;setup(iceServers);if(session.role===0&&callTarget){say('Calling @'+callTarget+'…');$('callHint').textContent='Waiting for an answer…';}else if(session.role===0){$('link').value=location.origin+'/#'+session.room;$('invite').hidden=false;say(callTarget?'Invitation sent. Waiting for '+callTarget:'Waiting for your guest');}else say('Connecting…');tick(id);}catch(e){if(id===generation){
 if(inviteRoom&&!session)void api('decline',{room:inviteRoom}).catch(()=>{});
 await stop(true,e.message||'Camera or microphone unavailable');
}}}
async function stop(tell=true,message='Call ended'){++generation;clearTimeout(timer);active=false;clearSecurity();if(tell&&session)api('leave').catch(()=>{});if(pc){pc.close();pc=null;}if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}$('local').srcObject=null;$('remote').srcObject=null;$('invite').hidden=true;session=null;ice=[];enable(false);say(message);}
$('start').onclick=start;$('end').onclick=()=>stop();$('mic').onclick=()=>{const t=stream?.getAudioTracks()[0];if(t){t.enabled=!t.enabled;$('mic').setAttribute('aria-pressed',String(!t.enabled));$('mic').textContent=t.enabled?'Mute mic':'Unmute mic';}};$('cam').onclick=()=>{const t=stream?.getVideoTracks()[0];if(t){t.enabled=!t.enabled;$('cam').setAttribute('aria-pressed',String(!t.enabled));$('cam').textContent=t.enabled?'Turn camera off':'Turn camera on';}};$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('link').value);$('copy').textContent='Copied';setTimeout(()=>$('copy').textContent='Copy link',1800);}catch{$('link').select();say('Select and copy the invitation link');}};
stage.classList.toggle('audioOnly',audioOnly);
$('linkNote').hidden=!!(inviteRoom||callTarget);
document.title=(audioOnly?'Audio call':'Video call')+' · BaaiChat';
enable(false);
if(callTarget&&!inviteRoom){$('guestName').textContent='@'+callTarget;$('monogram').textContent=callTarget[0].toUpperCase();$('start').textContent=audioOnly?'Start audio call':'Start video call';}
if(inviteRoom){$('start').textContent=audioOnly?'Join audio call':'Join video call';$('guestName').textContent=audioOnly?'Private audio call':'Private video call';say('Private invitation');}

async function accountApi(action,extra={}){const r=await fetch('/api/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Error(j.error);return j;}
function showAccount(u){$('accountPanel').hidden=!!u;$('signedIn').hidden=!u;window.rtAccount(u);$('start').disabled=!u;}
async function bootAccount(){try{const r=await accountApi('me');showAccount(r.user);}catch(e){$('accountPanel').hidden=false;$('accountStatus').textContent='Account service is unavailable. Please refresh and try again.';for(const el of $('accountForm').elements)el.disabled=true;$('start').disabled=true;}}
$('accountForm').addEventListener('submit',async e=>{e.preventDefault();const action=e.submitter?.id==='register'?'register':'login';$('accountStatus').textContent='Please wait…';try{const r=await accountApi(action,{username:$('username').value,password:$('password').value});$('password').value='';showAccount(r.user);$('accountStatus').textContent='';}catch(err){$('accountStatus').textContent=err.message;}});
$('logout').onclick=async()=>{await stop();try{await accountApi('logout');showAccount(null);}catch(e){say(e.message);}};
bootAccount().then(async()=>{
 if($('signedIn').hidden)return;
 try{
  const click=JSON.parse(sessionStorage.getItem('bc-call-click'));
  sessionStorage.removeItem('bc-call-click');
  if(!click||click.url!==location.pathname+location.search+location.hash||Date.now()-click.time>15000)return;
  if(inviteRoom){
   const {call}=await api('incoming');
   if(!call||call.room!==inviteRoom||call.audio!==audioOnly){say('This call has ended');return;}
   $('guestName').textContent='@'+call.username;$('monogram').textContent=call.username[0].toUpperCase();
  }
  if(inviteRoom||callTarget)void start();
 }catch{say('Tap to start your call');}
});

window.addEventListener('pagehide',()=>{if(session||stream||stage.classList.contains('inCall'))void stop();});
for(const key of ['mic','cam','end']){
 const control=$(key),describe=()=>{control.title=control.textContent;control.setAttribute('aria-label',control.textContent);};
 describe();new MutationObserver(describe).observe(control,{childList:true});
}

$('remote').onplaying=()=>{$('resumeAudio').hidden=true;};
$('resumeAudio').onclick=()=>{$('remote').play().catch(()=>say('Check your browser’s sound settings'));};

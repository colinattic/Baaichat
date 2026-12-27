'use strict';
const $=id=>document.getElementById(id);
const inviteRoom=location.hash.slice(1);
let stream,pc,session,active=false,timer,ice=[],generation=0;
const say=s=>$('status').textContent=s;
const enable=x=>{$('start').disabled=x;for(const id of ['mic','cam','end'])$(id).disabled=!x;$('mic').textContent='Mute mic';$('cam').textContent='Turn camera off';};
async function api(action,extra={}){const res=await fetch('/api/call',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...(session||{}),...extra}),cache:'no-store'});const data=await res.json();if(!res.ok)throw Error(data.error||'Call service error');return data;}
function setup(iceServers){pc=new RTCPeerConnection({iceServers});for(const t of stream.getTracks())pc.addTrack(t,stream);
pc.ontrack=e=>{$('remote').srcObject=e.streams[0];};
pc.onicecandidate=e=>{if(e.candidate&&active)api('signal',{kind:'ice',payload:e.candidate.toJSON()}).catch(()=>say('Connection interrupted'));};
pc.onconnectionstatechange=()=>{if(!pc)return;if(pc.connectionState==='failed')say('Connection failed. End the call and try a new invitation.');else if(pc.connectionState==='connected')say('Connected');};}
async function signal(kind,payload){await api('signal',{kind,payload});}
async function remoteDescription(desc){await pc.setRemoteDescription(desc);for(const c of ice)await pc.addIceCandidate(c);ice=[];}
async function tick(id){if(!active||id!==generation)return;try{const result=await api('poll');if(!active||id!==generation)return;for(const e of result.events){if(e.kind==='bye'){await stop(false,'Your guest left the call');return;}if(e.kind==='ready'&&session.role===0){const offer=await pc.createOffer();await pc.setLocalDescription(offer);await signal('offer',pc.localDescription.toJSON());say('Connecting…');}
if(e.kind==='offer'&&session.role===1){await remoteDescription(e.payload);const ans=await pc.createAnswer();await pc.setLocalDescription(ans);await signal('answer',pc.localDescription.toJSON());}
if(e.kind==='answer'&&session.role===0)await remoteDescription(e.payload);
if(e.kind==='ice'){if(pc.remoteDescription)await pc.addIceCandidate(e.payload);else ice.push(e.payload);}}
if(result.closed){await stop(false,'Call ended');return;}timer=setTimeout(()=>tick(id),350);}
catch(e){if(id===generation)await stop(false,e.message);}}
async function start(){enable(true);say('Requesting camera and microphone…');const id=++generation;try{stream=await navigator.mediaDevices.getUserMedia({video:true,audio:true});if(id!==generation){stream.getTracks().forEach(t=>t.stop());return;}$('local').srcObject=stream;const {iceServers,...newSession}=await api(inviteRoom?'join':'create',inviteRoom?{room:inviteRoom}:{});if(id!==generation){fetch('/api/call',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'leave',...newSession})}).catch(()=>{});return;}session=newSession;active=true;setup(iceServers);if(session.role===0){$('link').value=location.origin+'/#'+session.room;$('invite').hidden=false;say('Waiting for your guest');}else say('Connecting…');tick(id);}catch(e){if(id===generation)await stop(true,e.message||'Camera or microphone unavailable');}}
async function stop(tell=true,message='Call ended'){++generation;clearTimeout(timer);active=false;if(tell&&session)api('leave').catch(()=>{});if(pc){pc.close();pc=null;}if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}$('local').srcObject=null;$('remote').srcObject=null;$('invite').hidden=true;session=null;ice=[];enable(false);say(message);}
$('start').onclick=start;$('end').onclick=()=>stop();$('mic').onclick=()=>{const t=stream?.getAudioTracks()[0];if(t){t.enabled=!t.enabled;$('mic').textContent=t.enabled?'Mute mic':'Unmute mic';}};$('cam').onclick=()=>{const t=stream?.getVideoTracks()[0];if(t){t.enabled=!t.enabled;$('cam').textContent=t.enabled?'Turn camera off':'Turn camera on';}};$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('link').value);$('copy').textContent='Copied';setTimeout(()=>$('copy').textContent='Copy link',1800);}catch{$('link').select();say('Select and copy the invitation link');}};
if(inviteRoom){$('start').textContent='Join video call';say('You have a private video call invitation');}

async function accountApi(action,extra={}){const r=await fetch('/api/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...extra})});const j=await r.json();if(!r.ok)throw Error(j.error);return j;}
function showAccount(u){$('accountPanel').hidden=!!u;$('signedIn').hidden=!u;$('signedName').textContent=u?'Signed in as '+u.username:'';$('start').disabled=!u;}
async function bootAccount(){try{const r=await accountApi('me');showAccount(r.user);}catch(e){$('accountPanel').hidden=false;$('accountStatus').textContent='Account service is unavailable. Please refresh and try again.';for(const el of $('accountForm').elements)el.disabled=true;$('start').disabled=true;}}
$('accountForm').addEventListener('submit',async e=>{e.preventDefault();const action=e.submitter?.id==='register'?'register':'login';$('accountStatus').textContent='Please wait…';try{const r=await accountApi(action,{username:$('username').value,password:$('password').value});$('password').value='';showAccount(r.user);$('accountStatus').textContent='';}catch(err){$('accountStatus').textContent=err.message;}});
$('logout').onclick=async()=>{await stop();try{await accountApi('logout');showAccount(null);}catch(e){say(e.message);}};
bootAccount();

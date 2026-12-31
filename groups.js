(()=>{
 const dlg=$('groups'),api=(action,data={})=>request('/api/groups',action,data);
 const el=(tag,text,cls='')=>{const node=document.createElement(tag);node.className=cls;node.textContent=text;return node};
 const status=text=>$('gStatus').textContent=text;
 let before=null;
 let readVersion=0,current=null,members=[],last='',call=null,starting=false,version=0,loading=false,listSig='';
 const fileUrls=new Set();
 const releaseFiles=()=>{for(const u of fileUrls)URL.revokeObjectURL(u);fileUrls.clear();};
 function action(text,run,cls){
  const btn=el('button',text,cls);
  btn.onclick=async()=>{btn.disabled=true;try{await run();}catch(e){status(e.message);}finally{btn.disabled=false;}};
  return btn;
 }
 async function refresh(){
  if(!me||loading)return;
  loading=true;
  try{
   const {groups}=await api('list');
   const count=groups.filter(g=>g.unread||g.invited||g.online).length;
   $('groupBadge').textContent=count?String(count):'';
   if(JSON.stringify(groups)===listSig)return;
   listSig=JSON.stringify(groups);
   const list=$('gList');list.replaceChildren();
   if(!groups.length)list.append(el('small','Your group chats and invitations will appear here.','gRow'));
   for(const g of groups){
    const row=el('div','','gRow'),info=el('div','');
    info.append(el('strong',g.title),el('small',g.invited?'Invitation from @'+g.owner:g.online?g.online+' in call':g.unread?'New messages':'Created by @'+g.owner));
    row.append(info);
    if(g.invited)row.append(action('Decline',async()=>{await api('leave',{id:g.id});await refresh();},'gAlt'));
    row.append(action(g.invited?'Accept':'Open',async()=>{
     if(g.invited)await api('accept',{id:g.id});
     current=g;before=null;version++;last='';members=[];status('');
     $('groupTitle').textContent=g.title;$('gHome').hidden=true;$('gRoom').hidden=false;$('groupBack').hidden=false;
     $('gLeave').textContent=g.owner===me.username?'Delete':'Leave';
     $('gMembers').textContent='Loading…';$('gLog').replaceChildren();await history();
    }));
    list.append(row);
   }
  }catch(e){if(dlg.open)status(e.message);}finally{loading=false;}
 }
 async function context(m){
  const self=members.find(x=>x.id===me.id);
  if(!ownKey||!m?.key||!self?.key)throw Error('Open Messages on a linked browser first.');
  const mine=[self.key,...self.linked];
  if(!mine.includes(ownKey.publicKey))throw Error('This browser is no longer linked.');
  if(m.id===me.id)return {mine,theirs:mine,knownMine:await C.known(me.id,me.id,mine),key:await C.shared(ownKey,self.key)};
  return C.contact(me.id,{...ownKey,primary:self.key,linked:self.linked},m);
 }
 async function history(){
  if(!current)return;
  const id=current.id,n=version,read=++readVersion;
  try{
   const r=await api('history',{id,read:!document.hidden&&!before,before});
   if(n!==version||read!==readVersion)return;
   members=r.members;
   $('gMembers').textContent=members.map(m=>'@'+m.username).join(', ');
   $('gJoin').textContent=r.online?'Join call':'Video call';
   $('gJoin').disabled=starting||members.length<2;
   const sig=r.items.map(m=>m.id).join(',')+JSON.stringify(members);
   if(last===sig)return;
   const log=$('gLog'),frag=document.createDocumentFragment();BaaiFiles.release(log,fileUrls);
   if(before)frag.append(action('Back to latest messages',async()=>{before=null;last='';await history()},'gAlt'));
   if(r.hasMore)frag.append(action('Earlier messages',async()=>{before=r.items[0].id;last='';await history()},'gAlt'));
   if(!r.items.length)frag.append(el('small',members.length<2?'Waiting for someone to accept.':'Send the first message. Only current members receive it.'));
   for(const item of r.items){
    const m=members.find(x=>x.id===item.sender);
    const bubble=el('article','',item.sender===me.id?'mine':'');
    bubble.append(el('small',(m?'@'+m.username:'Former member')+' · '+new Date(item.created_at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})));
    const show=async payload=>{
     const v=await C.receive(ownKey,await context(m),item.sender,'group:'+id+':'+me.id,payload,item.sender===me.id);
     if(n!==version)return;
     if(typeof v.text==='string')bubble.append(document.createTextNode(v.text));
     else BaaiFiles.render(v,bubble,fileUrls,BaaiFiles.groupLimit);
    };
    if(item.payload){
     try{await show(item.payload);}catch{bubble.append('Encrypted message unavailable');}
    }else{
     const button=action('Open encrypted attachment',async()=>{
      const result=await api('payload',{id,messageId:String(item.id)});
      if(n!==version||!bubble.isConnected)return;
      await show(result.payload);button.remove();
     },'fileLoad');bubble.append(button);
    }
    bubble.append(deleteControl(item.sender===me.id,async scope=>{
     await api('delete_message',{id,messageId:String(item.id),scope});
     if(n===version){last='';await history()}
    }));
    frag.append(bubble);
   }
   if(n!==version||read!==readVersion)return;
   last=sig;log.replaceChildren(frag);log.scrollTop=log.scrollHeight;
  }catch(e){if(n===version&&read===readVersion){end();$('gLog').replaceChildren();last='';members=[];status(e.message);}}
 }
 $('gCreate').onsubmit=async e=>{
  e.preventDefault();const button=e.submitter;button.disabled=true;
  try{
   const names=$('gNames').value.trim().split(/[,\s]+/).map(s=>s.replace(/^@/,'').toLowerCase());
   await api('create',{title:$('gName').value,names});$('gCreate').reset();status('Invitations sent.');await refresh();
  }catch(e){status(e.message);}finally{button.disabled=false;}
 };
 $('gSend').onsubmit=async e=>{
  e.preventDefault();const text=$('gText').value.trim(),g=current,button=e.submitter;
  if(!text||!g||button.disabled)return;
  button.disabled=true;
  try{
   if(members.length<2)throw Error('Wait for a member to join.');
   const copies={};
   for(const m of members)copies[m.id]=await C.deliver(ownKey,await context(m),me.id,'group:'+g.id+':'+m.id,{text},true);
   if(current!==g)return;
   await api('send',{id:g.id,copies,senderKey:ownKey.publicKey});
   if(current===g){$('gText').value='';before=null;status('');await history();}
  }catch(e){status(e.message);}finally{button.disabled=false;}
 };
 function tile(name,stream,local){
  const fig=el('figure',''),video=el('video','');
  video.autoplay=true;video.playsInline=true;video.muted=local;
  fig.append(video,el('figcaption',name));$('gVideos').append(fig);
  video.srcObject=stream;
  video.play().catch(()=>{video.controls=true;});
  return fig;
 }
 function leave(data){
  fetch('/api/groups',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'hangup',...data}),keepalive:true}).catch(()=>{});
 }
 function end(){
  const c=call;call=null;
  if(c){
   clearTimeout(c.timer);leave(c.session);
   for(const p of c.links.values())p.pc.close();
   c.media.getTracks().forEach(t=>t.stop());
  }
  $('gVideos').replaceChildren();$('gStage').hidden=true;$('gJoin').hidden=false;
  $('gCam').setAttribute('aria-pressed','false');$('gMic').setAttribute('aria-pressed','false');$('gCam').textContent='Camera off';$('gMic').textContent='Mute';
 }
 async function syncCall(c){
  if(call!==c)return;
  try{
   const {peers,events}=await api('poll',c.session);
   if(call!==c)return;
   for(const [id,p] of c.links)if(!peers.some(m=>m.id===id&&m.token===p.token)){
    p.pc.close();p.tile?.remove();c.links.delete(id);
   }
   for(const m of peers){
    if(c.links.has(m.id))continue;
    const pc=new RTCPeerConnection({iceServers:c.servers});
    const send=(kind,data)=>api('signal',{...c.session,to:m.id,dest:m.token,kind,data});
    const link={pc,send,token:m.token,early:[]};c.links.set(m.id,link);
    for(const track of c.media.getTracks())pc.addTrack(track,c.media);
    pc.ontrack=e=>{if(call===c&&!link.tile)link.tile=tile('@'+m.username,e.streams[0],false);};
    pc.onicecandidate=e=>{if(e.candidate&&call===c)void send('ice',e.candidate.toJSON()).catch(()=>{});};
    pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed'&&call===c)status('Connection lost. Hang up and rejoin.');};
    if(me.id<m.id){
     await pc.setLocalDescription(await pc.createOffer());
     await send('offer',pc.localDescription);
    }
   }
   for(const event of events){
    const link=c.links.get(event.from);
    if(!link||event.source!==link.token||call!==c)continue;
    const {pc}=link;
    if(event.kind==='ice'){
     if(pc.remoteDescription)await pc.addIceCandidate(event.data);else link.early.push(event.data);
    }else{
     await pc.setRemoteDescription(event.data);
     for(const ice of link.early)await pc.addIceCandidate(ice);
     link.early=[];
     if(event.kind==='offer'){
      await pc.setLocalDescription(await pc.createAnswer());await link.send('answer',pc.localDescription);
     }
    }
   }
   if(call===c)c.timer=setTimeout(()=>syncCall(c),650);
  }catch(e){if(call===c){end();status(e.message);}}
 }
 $('gJoin').onclick=async()=>{
  if(!current||starting||call)return;
  const id=current.id,n=version;let media;
  starting=true;$('gJoin').disabled=true;
  try{
   media=await navigator.mediaDevices.getUserMedia({audio:true,video:{width:{ideal:640},height:{ideal:360}}});
   if(n!==version)return;
   const {token,iceServers}=await api('join',{id}),session={id,token};
   if(n!==version){leave(session);return;}
   call={session,media,servers:iceServers,links:new Map()};
   $('gStage').hidden=false;$('gJoin').hidden=true;tile('You',media,true);status('');
   void syncCall(call);
  }catch(e){if(n===version){end();status(e.message);}}
  finally{if(media&&call?.media!==media)media.getTracks().forEach(t=>t.stop());starting=false;$('gJoin').disabled=false;}
 };
 $('gEnd').onclick=end;
 for(const [id,type,yes,no] of [['gMic','audio','Mute','Unmute'],['gCam','video','Camera off','Camera on']]){
  $(id).onclick=()=>{const t=call?.media.getTracks().find(t=>t.kind===type);if(t){t.enabled=!t.enabled;$(id).setAttribute('aria-pressed',String(!t.enabled));$(id).textContent=t.enabled?yes:no;}};
 }
 function back(){
  version++;groupFileUI.clear();releaseFiles();end();current=null;members=[];last='';$('gText').value='';$('gLog').replaceChildren();status('');
  $('groupTitle').textContent='Groups';$('groupBack').hidden=true;$('gHome').hidden=false;$('gRoom').hidden=true;void refresh();
 }
 $('gLeave').onclick=async()=>{
  if(!current||!confirm(current.owner===me.username?'Delete the group and its messages for everyone?':'Leave this group? You will lose access to its messages.'))return;
  try{await api('leave',{id:current.id});back();}catch(e){status(e.message);}
 };
 $('groupOpen').onclick=()=>{dlg.showModal();void refresh();};
 $('groupBack').onclick=back;$('groupClose').onclick=()=>dlg.close();dlg.onclose=back;
 window.addEventListener('pagehide',()=>{version++;releaseFiles();end();});
 const groupFileUI=BaaiFiles.setup({
  button:$('groupFileAttach'),input:$('groupFileInput'),panel:$('groupFilePanel'),caption:$('groupFileCaption'),send:$('groupFileSend'),cancel:$('groupFileCancel'),
  max:BaaiFiles.groupLimit,scope:()=>version,canSend:()=>!!current&&!!ownKey&&members.length>=2,
  report:status,
  submit:async value=>{
   const g=current,copies={};
   for(const m of members)copies[m.id]=await C.deliver(ownKey,await context(m),me.id,'group:'+g.id+':'+m.id,value,true);
   if(current!==g)return;
   await api('send',{id:g.id,copies,senderKey:ownKey.publicKey});if(current===g){before=null;await history();}
  }
 });
 setInterval(()=>{if(!document.hidden&&me){if(current)void history();else void refresh();}},3200);
})();

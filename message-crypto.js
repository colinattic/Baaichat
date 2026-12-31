'use strict';
/* Experimental browser-to-browser encrypted messaging. Static device ECDH keys; no ratchet. Optional recovery uses its own approved device. */
globalThis.BaaiCrypto=(()=>{
 const subtle=globalThis.crypto?.subtle,enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
 const b64=bytes=>{const a=new Uint8Array(bytes);let s='';for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(s);};
 const un64=s=>{if(typeof s!=='string'||s.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(s))throw Error('Invalid encrypted data');return Uint8Array.from(atob(s),x=>x.charCodeAt(0));};
 let database;
 function db(){
  if(!database){
   const opening=new Promise((resolve,reject)=>{
    const r=indexedDB.open('baaichat-message-keys-v1',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('keys');
    r.onsuccess=()=>{
     const handle=r.result;
     const reset=()=>{if(database===opening)database=null};
     handle.onclose=reset;
     handle.onversionchange=()=>{reset();handle.close()};
     resolve(handle);
    };
    r.onerror=()=>reject(Error('Browser key storage is unavailable.'));
   });
   database=opening;
   opening.catch(()=>{if(database===opening)database=null});
  }
  return database;
 }
 async function read(key){
  for(let attempt=0;attempt<2;attempt++){
   const d=await db();
   try{
    return await new Promise((resolve,reject)=>{
     const r=d.transaction('keys').objectStore('keys').get(key);
     r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
   }catch(error){
    // A suspended mobile tab can resume with a closed IndexedDB connection.
    if(attempt||!['InvalidStateError','AbortError','UnknownError'].includes(error.name))throw error;
    if(database&&await database===d)database=null;
    d.close();
   }
  }
 }
 // Recovery is read-only. A failed read must never replace an existing key.
 async function savedIdentity(id){return (await read('restored:'+id))||read('own:'+id)}
 async function write(key,value,add=false){const d=await db();return new Promise((resolve,reject)=>{const t=d.transaction('keys','readwrite');const s=t.objectStore('keys');(add?s.add(value,key):s.put(value,key));t.oncomplete=()=>resolve();t.onabort=()=>reject(t.error||Error('Key storage failed'));});}
 async function generate(){const keys=await subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);return {privateKey:keys.privateKey,publicKey:b64(await subtle.exportKey('spki',keys.publicKey))};}
 async function identity(id){const k='own:'+id;let own=await savedIdentity(id);if(!own){const fresh=await generate();try{await write(k,fresh,true);own=fresh;}catch(e){own=await read(k);if(!own)throw e;}}return own;}
 async function shared(own,peerKey){const remote=await subtle.importKey('spki',un64(peerKey),{name:'ECDH',namedCurve:'P-256'},false,[]);const secret=await subtle.deriveBits({name:'ECDH',public:remote},own.privateKey,256);const key=await subtle.importKey('raw',secret,'HKDF',false,['deriveKey']);new Uint8Array(secret).fill(0);return key;}
 const devices=(primary,linked=[])=>[primary,...[...linked].sort()];
 function roster(own){return devices(own.primary||own.publicKey,own.linked)}
 // Formerly approved keys may open history, but are never delivery targets.
 async function known(ownId,peerId,active){
  const id='known:'+ownId+':'+peerId;
  const past=await read(id)||[];
  const keys=[...new Set([...active,...past])].slice(0,32);
  if(active.some(k=>!past.includes(k)))await write(id,keys);
  return keys;
 }
 async function contact(ownId,own,other){
  if(!other?.key)throw Error('Ask this contact to open Messages and enable encryption.');
  const id='peer:'+ownId+':'+other.id;
  let pin=await read(id);
  if(!pin){
   const fresh={key:other.key,verified:false};
   try{await write(id,fresh,true);pin=fresh}catch(e){pin=await read(id);if(!pin)throw e}
  }
  if(pin.key!==other.key)throw Error('Contact encryption key changed. Sending blocked.');
  const mine=roster(own),theirs=devices(other.key,other.linked);
  if(!mine.includes(own.publicKey))throw Error('This device is no longer linked.');
  const multi=mine.length>1||theirs.length>1;
  const order=[[ownId,multi?mine:mine[0]],[other.id,multi?theirs:theirs[0]]].sort((a,b)=>a[0].localeCompare(b[0]));
  const digest=new Uint8Array(await subtle.digest('SHA-256',enc.encode(JSON.stringify(['BaaiChat safety code v1',order]))));
  const safety=Array.from(digest.subarray(0,16),x=>x.toString(16).padStart(2,'0')).join('').match(/.{4}/g).join(' ').toUpperCase();
  const review=pin.verified===true&&(pin.safety?pin.safety!==safety:multi);
  const [knownMine,knownTheirs]=await Promise.all([known(ownId,ownId,mine),known(ownId,other.id,review?[pin.key]:theirs)]);
  return {ownId,knownMine,knownTheirs,id:other.id,key:await shared(own,other.key),pinId:id,pinnedKey:pin.key,verified:pin.verified===true&&!review,review,safety,mine,theirs};
 }
 async function verify(ctx){
  const pin=await read(ctx.pinId);
  if(!pin||pin.key!==ctx.pinnedKey)throw Error('Contact key changed.');
  await write(ctx.pinId,{key:pin.key,verified:true,safety:ctx.safety});ctx.knownTheirs=await known(ctx.ownId,ctx.id,ctx.theirs);
  ctx.verified=true;ctx.review=false;
 }
 const context=(sender,recipient)=>enc.encode(JSON.stringify(['BaaiChat message v1',sender,recipient]));
 async function messageKey(secret,salt,info){return subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info},secret,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
 async function seal(secret,sender,recipient,value){const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12)),info=context(sender,recipient);const key=await messageKey(secret,salt,info);const c=await subtle.encrypt({name:'AES-GCM',iv,additionalData:info,tagLength:128},key,enc.encode(JSON.stringify(value)));return JSON.stringify({v:1,s:b64(salt),i:b64(iv),c:b64(c)});}
 async function open(secret,sender,recipient,envelope){const e=JSON.parse(envelope);if(e.v!==1)throw Error('Unsupported encrypted message');const salt=un64(e.s),iv=un64(e.i),cipher=un64(e.c);if(salt.length!==32||iv.length!==12||cipher.length>2850000)throw Error('Invalid encrypted message');const info=context(sender,recipient),key=await messageKey(secret,salt,info);return JSON.parse(dec.decode(await subtle.decrypt({name:'AES-GCM',iv,additionalData:info,tagLength:128},key,cipher)));}
 // Encrypt the body once. Only the short content key is wrapped per device.
 const importSecret=bytes=>subtle.importKey('raw',bytes,'HKDF',false,['deriveKey']);
 async function deliver(own,ctx,sender,recipient,value,group=false){
  if(!ctx.mine.includes(own.publicKey))throw Error('This browser is no longer linked.');
  if(ctx.review)throw Error('Messaging devices changed. Verify this contact again in Messages.');
  if(ctx.mine.length===1&&ctx.theirs.length===1)return seal(ctx.key,sender,recipient,value);
  const targets=new Set(group?ctx.theirs:[...ctx.mine,...ctx.theirs]);
  const bytes=crypto.getRandomValues(new Uint8Array(32)),from=own.publicKey;
  try{
   const body=await seal(await importSecret(bytes),sender,recipient,value);
   const wraps=await Promise.all([...targets].map(async key=>({
    key,box:await seal(await shared(own,key),'wrap:'+sender+':'+from,recipient+':'+key,b64(bytes))
   })));
   return JSON.stringify({v:2,from,wraps,body});
  }finally{bytes.fill(0)}
 }
 async function receive(own,ctx,sender,recipient,payload,mine){
  const e=JSON.parse(payload);
  if(e.v===1){
   if(own.primary&&own.primary!==own.publicKey)throw Error('Earlier device');
   return open(ctx.key,sender,recipient,payload);
  }
  if(e.v!==2||!Array.isArray(e.wraps))throw Error('Invalid message');
  const approved=mine?(ctx.knownMine||ctx.mine):(ctx.knownTheirs||ctx.theirs);
  if(!approved.includes(e.from))throw Error('Unrecognized sending device');
  const wrap=e.wraps.find(w=>w.key===own.publicKey);
  if(!wrap)throw Error('Earlier device');
  const bytes=un64(await open(await shared(own,e.from),'wrap:'+sender+':'+e.from,recipient+':'+own.publicKey,wrap.box));
  try{return await open(await importSecret(bytes),sender,recipient,e.body)}finally{bytes.fill(0)}
 }

 // Recovery is a separate, explicitly approved messaging device. Never export
 // the original browser key or derive a secret from a login credential.
 const curve={name:'ECDH',namedCurve:'P-256'};
 const recoveryAAD=(id,primary,key)=>enc.encode(JSON.stringify(['BaaiChat recovery v1',id,primary,key]));
 async function recoveryKey(code,usage){
  const hex=code.replace(/[ -]/g,'').toUpperCase();
  if(!/^[A-F0-9]{32}$/.test(hex))throw Error('Enter all 32 characters of your message recovery code.');
  const bytes=Uint8Array.from(hex.match(/../g),pair=>parseInt(pair,16));
  try{return await subtle.importKey('raw',bytes,'AES-GCM',false,[usage])}finally{bytes.fill(0)}
 }
 async function createBackup(id,primary){
  const pair=await subtle.generateKey(curve,true,['deriveBits']);
  const key=b64(await subtle.exportKey('spki',pair.publicKey));
  const code=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('').toUpperCase().match(/..../g).join('-');
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await subtle.wrapKey('pkcs8',pair.privateKey,await recoveryKey(code,'wrapKey'),
   {name:'AES-GCM',iv,additionalData:recoveryAAD(id,primary,key)});
  return {code,key,recovery_box:'v1.'+b64(iv)+'.'+b64(encrypted)};
 }
 async function openBackup(id,primary,device,code){
  const secret=await recoveryKey(code,'unwrapKey');
  try{
   const [v,iv,wrapped,...extra]=device.recovery_box.split('.');
   if(v!=='v1'||extra.length||un64(iv).length!==12)throw Error();
   const privateKey=await subtle.unwrapKey('pkcs8',un64(wrapped),secret,
    {name:'AES-GCM',iv:un64(iv),additionalData:recoveryAAD(id,primary,device.key)},curve,false,['deriveBits']);
   return {privateKey,publicKey:device.key};
  }catch{throw Error('Could not restore. Check your recovery code and account.')}
 }
 async function saveRestored(id,expected,restored){
  // Never replace the original key, even when another tab signs in during recovery.
  const d=await db();
  await new Promise((resolve,reject)=>{
   const tx=d.transaction('keys','readwrite'),keys=tx.objectStore('keys');
   const own=keys.get('own:'+id),prior=keys.get('restored:'+id);
   prior.onsuccess=()=>{
    if((prior.result||own.result)?.publicKey!==expected){tx.abort();return}
    keys.put(restored,'restored:'+id);
   };
   tx.oncomplete=resolve;
   tx.onabort=()=>reject(Error('Could not save this key. Refresh Messages and try again.'));
  });
 }
 return {createBackup,openBackup,saveRestored,b64,un64,generate,identity,savedIdentity,shared,contact,verify,seal,open,deliver,receive,roster,known};
})();

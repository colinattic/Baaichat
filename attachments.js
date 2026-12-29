'use strict';
// Files are encrypted using the conversation's existing browser keys before sending.
const BaaiFiles=(()=>{
 const limit=2*1024*1024,groupLimit=512*1024;
 const formats={
  'image/jpeg':['jpg','jpeg'],'image/png':['png'],'image/webp':['webp'],'image/gif':['gif'],
  'video/mp4':['mp4'],'video/webm':['webm'],'application/pdf':['pdf'],'text/plain':['txt'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['docx']
 };
 const nameOf=n=>String(n||'Attachment').replace(/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/g,'_').slice(0,120);
 const mimeOf=n=>Object.keys(formats).find(t=>formats[t].includes(n.split('.').pop().toLowerCase()));
 function check(bytes,mime){
  const at=(i,s)=>[...s].every((c,j)=>bytes[i+j]===c.charCodeAt(0));
  const start=(...arr)=>arr.every((x,i)=>bytes[i]===x);
  switch(mime){
   case 'image/jpeg':return start(255,216,255);
   case 'image/png':return start(137,80,78,71,13,10,26,10);
   case 'image/webp':return at(0,'RIFF')&&at(8,'WEBP');
   case 'image/gif':return at(0,'GIF87a')||at(0,'GIF89a');
   case 'video/mp4':return at(4,'ftyp');
   case 'video/webm':return start(26,69,223,163);
   case 'application/pdf':return at(0,'%PDF-');
   case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':return start(80,75,3,4);
   case 'text/plain':try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);return !bytes.includes(0);}catch{return false;}
   default:return false;
  }
 }
 const sizeText=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.ceil(n/1024))+' KB';
 async function read(file,max){
  if(!file||!file.size||file.size>max)throw Error('Choose a file up to '+sizeText(max)+'.');
  const name=nameOf(file.name),mime=mimeOf(name);
  if(!mime)throw Error('Choose a JPG, PNG, WebP, GIF, MP4, WebM, PDF, TXT or DOCX file.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!check(bytes,mime))throw Error('The file format does not match its extension.');
  return {type:'attachment',name,mime,data:C.b64(bytes)};
 }
 function render(value,root,urls,max=limit){
  if(value.type!=='attachment'||typeof value.name!=='string'||typeof value.data!=='string'||value.data.length>4*Math.ceil(max/3))throw Error('Invalid attachment');
  const name=nameOf(value.name),mime=mimeOf(name),bytes=C.un64(value.data);
  if(mime!==value.mime||!bytes.length||bytes.length>max||!check(bytes,mime))throw Error('Invalid attachment');
  const card=document.createElement('div');card.className='fileCard';
  const visual=mime.startsWith('image/')||mime.startsWith('video/');
  const url=URL.createObjectURL(new Blob([bytes],{type:visual?mime:'application/octet-stream'}));urls.add(url);
  if(visual){
   const media=document.createElement(mime.startsWith('image/')?'img':'video');
   if(media.tagName==='VIDEO'){media.controls=true;media.playsInline=true;media.preload='metadata';}
   else{media.alt=name;media.loading='lazy';}
   media.src=url;card.append(media);
  }
  const label=document.createElement('strong');label.textContent=name;
  const meta=document.createElement('small');meta.textContent=sizeText(bytes.length)+' · '+name.split('.').pop().toUpperCase();
  const download=document.createElement('a');download.href=url;download.download=name;download.textContent='Download';download.className='fileDownload';
  card.append(label,meta,download);root.append(card);
 }
 function release(root,urls){for(const media of root.querySelectorAll('audio[src],video[src],img[src],a[href]')){
  const u=media.src||media.href;if(urls.has(u)){URL.revokeObjectURL(u);urls.delete(u);}
 }}
 function setup({button,input,panel,caption,send,cancel,max,canSend,submit,report,scope}){
  let draft=null,generation=0,busy=false;
  function clear(){generation++;draft=null;input.value='';panel.hidden=true;caption.textContent='';send.disabled=false;}
  button.onclick=()=>{if(canSend())input.click();else report('Enable encryption with your contact first.');};
  input.onchange=async()=>{
   const file=input.files?.[0];clear();if(!file)return;
   const n=generation,where=scope();caption.textContent='Preparing attachment…';panel.hidden=false;send.disabled=true;
   try{const value=await read(file,max);if(n!==generation||scope()!==where)return;
    draft=value;caption.textContent=value.name+' · '+sizeText(file.size);send.disabled=false;
   }catch(e){if(n===generation){clear();report(e.message);}}
  };
  cancel.onclick=clear;
  send.onclick=async()=>{
   if(!draft||busy||!canSend())return;
   const n=generation,where=scope(),value=draft;busy=true;send.disabled=true;caption.textContent='Encrypting and sending…';
   try{await submit(value);if(n===generation&&scope()===where)clear();}
   catch(e){if(n===generation&&scope()===where){caption.textContent=value.name;report(e.message);send.disabled=false;}}
   finally{busy=false;}
  };
  return {clear};
 }
 return {limit,groupLimit,render,release,setup};
})();

'use strict';
const $=id=>document.getElementById(id);
const page=document.body.dataset.recoveryPage;
let busy=false,token='';
function status(text,error=false){$('recoveryStatus').textContent=text;$('recoveryStatus').dataset.state=error?'error':'ok';}
async function api(action,fields={}){
 const r=await fetch('/api/recovery',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(15000)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(data.error||'Unable to complete the request.');return data;
}
if(page==='forgot-password'){
 status('Checking email recovery…');
 api('availability').then(data=>{
  if(data.enabled){$('recoveryForm').hidden=false;status('');}
  else status('Email recovery is not available yet. If you are signed in on another device, use Account Security or contact support.');
 }).catch(()=>status('Unable to load recovery settings. Refresh to try again.',true));
}else{
 const params=new URLSearchParams(location.hash.slice(1));token=params.get('token')||'';
 // Fragment secrets never go to the server as URLs and are removed from browser history.
 if(location.hash)history.replaceState(null,'',location.pathname);
 if(/^[a-f0-9]{64}$/.test(token))$('recoveryForm').hidden=false;
 else{token='';status('This link is missing or invalid. Reopen the email or request a new link.',true);}
}
$('recoveryForm').addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;
 if(page==='reset-password'&&$('newPassword').value!==$('confirmPassword').value){status('Passwords do not match.',true);return;}
 busy=true;$('submitRecovery').disabled=true;status('Working…');
 try{
  if(page==='forgot-password'){
   const r=await api('request_reset',{email:$('email').value.trim()});
   $('recoveryForm').reset();$('recoveryForm').hidden=true;status(r.message);
  }else if(page==='verify-email'){
   await api('verify_email',{token});token='';$('recoveryForm').hidden=true;status('Email verified. Account recovery is now enabled for this address.');
   $('recoveryDone').href='/security';$('recoveryDone').textContent='Open Account Security';$('recoveryDone').hidden=false;
  }else{
   await api('reset_password',{token,newPassword:$('newPassword').value,confirmPassword:$('confirmPassword').value});
   token='';$('recoveryForm').reset();$('recoveryForm').hidden=true;status('Password reset. All sessions have been signed out. Sign in with your new password.');$('recoveryDone').hidden=false;
  }
 }catch(e){
  status(e.name==='TimeoutError'?'Connection timed out. Try again.':e.message,true);
  if(page==='reset-password')$('recoveryForm').reset();
 }finally{busy=false;$('submitRecovery').disabled=false;}
});

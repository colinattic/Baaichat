'use strict';
const $=id=>document.getElementById(id);
let busy=false, selected=null;
let emailBusy=false;
async function recoveryApi(action,fields={}){
 const r=await fetch('/api/recovery',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(15000)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok){const e=new Error(data.error||'Email recovery unavailable.');e.status=r.status;throw e;}return data;
}
async function loadRecovery(message=''){
 try{
  const data=await recoveryApi('status');
  $('recoveryEmailForm').hidden=!data.enabled||data.verified;
  $('verifiedEmail').hidden=!data.verified;
  $('recoveryEmailBadge').hidden=!data.enabled&&!data.verified;
  $('recoveryEmailBadge').textContent=data.verified?'Verified':data.pendingEmail?'Pending verification':'Not verified';
  $('recoveryEmailBadge').dataset.state=data.verified?'success':'neutral';
  $('recoveryEmailStatus').dataset.state=data.enabled&&(data.verified||data.pendingEmail||message)?'success':'neutral';
  $('verifiedEmail').textContent=data.verified?'Verified recovery email: '+data.email+'. Changing a verified address is not yet available; contact support if you need help.':'';
  $('recoveryEmailStatus').textContent=message||(data.verified?(data.enabled?'Your verified email can be used for account recovery.':'Your email remains verified, but email recovery is currently unavailable.'):!data.enabled?'Email delivery is not enabled yet. Your current sign-in and security controls are unchanged.':data.pendingEmail?'Check your inbox for the verification link.':'Verify a private email to enable account recovery.');
  if(data.pendingEmail&&!$('recoveryEmail').value)$('recoveryEmail').value=data.pendingEmail;
  $('sendVerification').textContent=data.pendingEmail?'Send a new verification link':'Send verification link';
 }catch(e){
  $('recoveryEmailForm').hidden=true;$('recoveryEmailBadge').hidden=true;$('verifiedEmail').hidden=true;
  $('recoveryEmailStatus').dataset.state='error';$('recoveryEmailStatus').textContent=e.status===401?'Sign in again to manage recovery email.':'Unable to load recovery email. Refresh to try again.';
 }
}
$('recoveryEmailForm').onsubmit=async e=>{
 e.preventDefault();if(emailBusy)return;emailBusy=true;$('sendVerification').disabled=true;
 $('recoveryEmailStatus').dataset.state='neutral';$('recoveryEmailStatus').textContent='Sending verification link…';
 try{await recoveryApi('request_verification',{email:$('recoveryEmail').value,currentPassword:$('recoveryPassword').value});await loadRecovery('Verification email sent. Open the link in your inbox.');}
 catch(e){$('recoveryEmailStatus').dataset.state='error';$('recoveryEmailStatus').textContent=e.message;}
 finally{$('recoveryPassword').value='';emailBusy=false;$('sendVerification').disabled=false;}
};

const actions={login:'Signed in',password_changed:'Password changed',session_revoked:'Session signed out',other_sessions_revoked:'Other sessions signed out'};
function item(tag,text,className){
 const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;
}
function date(value){
 if(!value)return 'Sign-in time not recorded';
 const d=new Date(value);return Number.isNaN(d.getTime())?'Time unavailable':d.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
}
async function api(action,fields={}){
 const r=await fetch('/api/security',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields})});
 const data=await r.json().catch(()=>({}));
 if(!r.ok){const err=new Error(data.error||'Unable to complete the request.');err.status=r.status;throw err;}return data;
}
function needsSignIn(message){
 $('securityContent').hidden=true;$('signInPanel').hidden=false;$('securityStatus').textContent=message;
 if($('revokeDialog').open)$('revokeDialog').close();
 $('changePassword').reset();$('revokeForm').reset();$('recoveryEmailForm').reset();$('retrySecurity').hidden=true;
}
function openRevoke(session){
 if(busy)return;selected=session;
 $('revokeForm').reset();$('revokeStatus').textContent='';
 $('revokeTitle').textContent=session?'Sign out this session':'Sign out other sessions';
 $('revokeDescription').textContent=session?'Confirm your password to sign out '+session.device_label+'.':'Confirm your password to sign out all other sessions. This device stays signed in.';
 $('revokeDialog').showModal();$('revokePassword').focus();
}
function render(data){
 $('sessions').replaceChildren();
 for(const session of data.sessions){
  const row=item('div',undefined,'security-entry'),info=item('div',undefined,'security-entry-info');
  info.append(item('strong',session.device_label),item('small',session.signed_in_at?'Signed in '+date(session.signed_in_at):'Session predates activity tracking'),item('small','Expires '+date(session.expires_at)));
  if(session.current)info.append(item('span','This session','security-current'));
  row.append(info);
  if(!session.current){const b=item('button','Sign out','secondary');b.type='button';b.onclick=()=>openRevoke(session);row.append(b);}
  $('sessions').append(row);
 }
 if(!data.sessions.length)$('sessions').append(item('p','No active sessions.'));
 if(data.sessions.length===100)$('sessions').append(item('p','Showing up to 100 sessions. You can still sign out all other sessions.'));
 $('revokeOthers').disabled=!data.sessions.some(x=>!x.current);
 $('activity').replaceChildren();
 for(const activity of data.events){
  const row=item('div',undefined,'security-entry'),info=item('div',undefined,'security-entry-info');
  info.append(item('strong',actions[activity.event]||'Security activity'),item('small',activity.device_label+' · '+date(activity.created_at)));row.append(info);$('activity').append(row);
 }
 if(!data.events.length)$('activity').append(item('p','No recorded security activity yet. New sign-ins and changes will appear here.'));
 $('signInPanel').hidden=true;$('securityContent').hidden=false;
}
async function load(message=''){
 try{render(await api('get'));void loadRecovery();$('securityStatus').textContent=message;$('retrySecurity').hidden=true;}
 catch(e){if(e.status===401)needsSignIn('Sign in to view your security settings.');else{$('securityStatus').textContent=e.message;$('retrySecurity').hidden=false;$('signInPanel').hidden=true;}}
}
$('refreshSecurity').onclick=async()=>{if(busy)return;busy=true;$('refreshSecurity').disabled=true;try{await load();}finally{busy=false;$('refreshSecurity').disabled=false;}};
$('retrySecurity').onclick=async()=>{if(busy)return;busy=true;$('retrySecurity').disabled=true;try{await load();}finally{busy=false;$('retrySecurity').disabled=false;}};
$('revokeOthers').onclick=()=>openRevoke(null);
$('cancelRevoke').onclick=()=>{if(!busy)$('revokeDialog').close();};
$('revokeDialog').addEventListener('close',()=>{$('revokeForm').reset();selected=null;});
$('revokeDialog').addEventListener('cancel',e=>{if(busy)e.preventDefault();});
$('revokeForm').onsubmit=async e=>{
 e.preventDefault();if(busy)return;busy=true;$('confirmRevoke').disabled=true;$('cancelRevoke').disabled=true;$('revokeStatus').textContent='';
 try{
  const r=await api(selected?'revoke':'revoke_others',{currentPassword:$('revokePassword').value,...(selected?{id:selected.id}:{})});
  $('revokeDialog').close();await load(r.revoked===1?'Session signed out.':r.revoked+' sessions signed out.');
 }catch(e){if(e.status===401)needsSignIn(e.message);else $('revokeStatus').textContent=e.message;$('revokePassword').value='';}
 finally{busy=false;$('confirmRevoke').disabled=false;$('cancelRevoke').disabled=false;}
};
$('changePassword').onsubmit=async e=>{
 e.preventDefault();if(busy)return;
 if($('newPassword').value!==$('confirmPassword').value){$('passwordStatus').textContent='New passwords do not match.';return;}
 if(!confirm('Change your password and sign out every session?'))return;
 busy=true;$('changeButton').disabled=true;$('passwordStatus').textContent='';
 try{
  const r=await api('change_password',{currentPassword:$('currentPassword').value,newPassword:$('newPassword').value});
  if(!r.signInRequired)throw new Error('Password change was not confirmed.');
  needsSignIn('Password changed. All sessions have been signed out. Sign in with your new password.');
 }catch(e){if(e.status===401)needsSignIn(e.message);else $('passwordStatus').textContent=e.message;}
 finally{$('changePassword').reset();busy=false;$('changeButton').disabled=false;}
};
void load();

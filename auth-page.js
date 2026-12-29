'use strict';
const $=id=>document.getElementById(id);
const form=$('authForm');
const signup=form.dataset.mode==='signup';
const nav=globalThis.bcAuthNavigation;
const returnTo=nav.fromFragment();
let busy=false;
if($('signinLink'))$('signinLink').href=nav.path('login',returnTo);
if($('signupLink'))$('signupLink').href=nav.path('signup',returnTo);
for(const button of document.querySelectorAll('[data-password]')){
 const input=$(button.dataset.password);
 button.addEventListener('click',()=>{
  const visible=input.type==='password';input.type=visible?'text':'password';
  button.textContent=visible?'Hide':'Show';button.setAttribute('aria-pressed',String(visible));
  button.setAttribute('aria-label',visible?'Hide '+(input.id==='confirmPassword'?'confirmed password':'password'):'Show '+(input.id==='confirmPassword'?'confirmed password':'password'));
 });
}
function feedback(){
 if(!signup)return;
 const p=$('password').value,c=$('confirmPassword').value;
 $('passwordLength').textContent=p.length?(p.length>=12?'Meets minimum length.':(12-p.length)+' more characters needed.'):'';
 $('passwordLength').dataset.state=p.length>=12?'ok':'error';
 $('passwordMatch').textContent=c?(p===c?'Passwords match.':'Passwords do not match.'):'';
 $('passwordMatch').dataset.state=p===c?'ok':'error';
 $('confirmPassword').setCustomValidity(c&&p!==c?'Passwords do not match.':'');
}
if(signup){$('password').addEventListener('input',feedback);$('confirmPassword').addEventListener('input',feedback);}
async function request(action,fields={}){
 const r=await fetch('/api/account',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(15000)});
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(data.error||'Unable to connect. Please try again.');
 return data;
}
form.addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;
 feedback();
 if(!form.reportValidity())return;
 busy=true;$('submitAuth').disabled=true;$('submitAuth').textContent=signup?'Creating account…':'Signing in…';$('authStatus').textContent='';
 try{
  const fields={username:$('username').value.trim(),password:$('password').value};
  if(signup)Object.assign(fields,{displayName:$('displayName').value.trim(),bio:$('bio').value.trim(),privateProfile:form.elements.visibility.value==='private',contactPolicy:$('contactPolicy').value,acceptedPolicies:$('acceptedPolicies').checked,policyVersion:form.dataset.policyVersion});
  const data=await request(signup?'register':'login',fields);
  if(!data.user?.id)throw Error('Sign-in was not confirmed. Please try signing in again.');
  $('password').value='';if(signup)$('confirmPassword').value='';
  location.replace(returnTo);
 }catch(e){
  $('authStatus').textContent=e.name==='TimeoutError'?'Connection timed out. Please try again.':e.message;
  $('password').value='';if(signup)$('confirmPassword').value='';feedback();$('password').focus();
 }finally{busy=false;$('submitAuth').disabled=false;$('submitAuth').textContent=signup?'Create account':'Sign in';}
});
// An existing session can open the requested destination directly.
request('me').then(data=>{if(data.user?.id&&!busy)location.replace(returnTo);}).catch(()=>{});

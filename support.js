'use strict';
const $=id=>document.getElementById(id);
const labels={account:'Account',privacy:'Privacy and data',safety:'Safety',billing:'Verification and billing',technical:'Technical issue',feedback:'Feedback',deletion:'Account deletion'};
const status=t=>{$('supportStatus').textContent=t;};
let actor=null;
const api=async(action,params={},endpoint='/api/support')=>{
  const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...params})});
  const data=await r.json();if(!r.ok)throw Error(data.error||'Request unavailable.');return data;
};
function element(tag,value,className){
  const e=document.createElement(tag);if(value!==undefined)e.textContent=value;if(className)e.className=className;return e;
}
function card(ticket,admin){
  const box=element('div',undefined,'ticket'),row=element('div',undefined,'row');
  row.append(element('small',labels[ticket.category]||ticket.category),element('span',({open:'Awaiting response',answered:'Answered',closed:'Closed'})[ticket.status], 'state '+ticket.status));box.append(row);
  box.append(element('h3',ticket.subject),element('small',(admin?'@'+ticket.username+' · ':'')+new Date(ticket.created_at).toLocaleString()),element('p',ticket.details));
  if(ticket.response){
    const response=element('div',undefined,'response');response.append(element('strong','BaaiChat Support'),element('p',ticket.response));box.append(response);
  }
  if(admin&&ticket.status==='open'){
    const form=element('form'),label=element('label','Reply to request'),input=element('textarea');input.id='reply-'+ticket.id;label.htmlFor=input.id;input.required=true;input.minLength=3;input.maxLength=2000;input.rows=3;const button=element('button','Send response');form.append(label,input,button);
    form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;try{await api('admin_reply',{id:ticket.id,version:ticket.version,response:input.value});status('Response sent.');await refreshInbox();await refreshRequests();}catch(e){status(e.message);button.disabled=false;}});box.append(form);
  }else if(!admin&&ticket.status!=='closed'){
    const button=element('button','Close request','secondary');button.type='button';button.onclick=async()=>{if(!confirm('Close this request? You can create another if you still need help.'))return;button.disabled=true;try{await api('close',{id:ticket.id,version:ticket.version});status('Request closed.');await refreshRequests();if(actor?.is_moderator&&actor?.red_verified)await refreshInbox();}catch(e){status(e.message);button.disabled=false;}};box.append(button);
  }
  return box;
}
async function loadList(id,action,admin){
  const data=await api(action);const list=$(id);list.replaceChildren(...data.tickets.map(ticket=>card(ticket,admin)));
  if(!data.tickets.length)list.append(element('p',admin?'No requests in the inbox.':'No support requests yet.'));
}
const refreshRequests=()=>loadList('requestList','list',false);
const refreshInbox=()=>loadList('inboxList','admin_list',true);
$('refreshRequests').onclick=()=>refreshRequests().catch(e=>status(e.message));
$('refreshInbox').onclick=()=>refreshInbox().catch(e=>status(e.message));
$('category').onchange=()=>{$('formHint').textContent=$('category').value==='deletion'?'Support will review your deletion request manually. Submitting this form does not delete your account.':'';};
$('supportForm').onsubmit=async e=>{
  e.preventDefault();const button=$('submitRequest');button.disabled=true;$('submitStatus').textContent='Sending request…';
  try{await api('create',{category:$('category').value,subject:$('subject').value,details:$('details').value});e.target.reset();$('formHint').textContent='';$('submitStatus').textContent='Request sent to BaaiChat support.';await refreshRequests();if(actor?.red_verified&&actor?.is_moderator)await refreshInbox();}
  catch(e){$('submitStatus').textContent=e.message;}finally{button.disabled=false;}
};
(async()=>{
  try{
    const {user}=await api('me',{},'/api/account');actor=user;
    if(!actor){$('sessionStatus').textContent='Sign in to submit a request or view replies.';return;}
    $('supportSignIn').hidden=true;$('requestPanel').hidden=false;$('requestsPanel').hidden=false;$('accountLabel').textContent='@'+actor.username;
    await refreshRequests();
    if(actor.is_moderator&&actor.red_verified){$('adminPanel').hidden=false;await refreshInbox();}
  }catch(e){$('sessionStatus').textContent='Unable to check your session. Try again shortly.';status(e.message);}
})();

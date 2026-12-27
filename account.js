const form=document.querySelector('#account-form'), status=document.querySelector('#account-status'), logout=document.querySelector('#logout');
async function request(action,data){const r=await fetch('/api/account/'+action,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const b=await r.json();if(!r.ok)throw Error(b.error||'Request failed');return b;}
function signed(b){form.hidden=true;logout.hidden=false;status.textContent='Signed in as '+b.email;}
form.addEventListener('submit',async e=>{e.preventDefault();const buttons=form.querySelectorAll('button');buttons.forEach(b=>b.disabled=true);try{signed(await request(e.submitter.value,{email:form.email.value,password:form.password.value}));form.reset();}catch(err){status.textContent=err.message;}finally{buttons.forEach(b=>b.disabled=false);}});
logout.addEventListener('click',async()=>{try{await request('logout',{});form.hidden=false;logout.hidden=true;status.textContent='Signed out';}catch(e){status.textContent=e.message;}});
request('me').then(signed).catch(()=>{status.textContent='Sign in or create an account';});

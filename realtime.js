(()=>{
 const get=id=>document.getElementById(id);
 let account=null,busy=false;
 async function update(){
  if(!account||busy||document.hidden)return;
  busy=true;
  try{
   const res=await fetch('/api/social',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'notifications',list:false})});
   if(!res.ok)return;
   const data=await res.json(),total=Number(data.messages)+Number(data.unread);
   for(const id of ['bellCount','sideCount']){
    get(id).hidden=!total;get(id).textContent=total>99?'99+':String(total);
   }
   for(const id of ['notificationBell','sidebarNotifications'])get(id).setAttribute('aria-label','Real Time notifications, '+total+' unread');
  }catch{}finally{busy=false;}
 }
 window.rtAccount=user=>{
  account=user;
  get('topUser').hidden=!user;
  get('identity').textContent=user?'@'+user.username:'';
  window.bcHeaderAccount(user);
  get('adminNav').hidden=get('adminTop').hidden=!(user?.is_moderator&&user.red_verified);
  for(const id of ['mobileProfile','myProfileButton'])get(id).href=user?'/feed?profile='+encodeURIComponent(user.username):'/feed';
  void update();
 };
 get('notificationBell').onclick=get('sidebarNotifications').onclick=()=>location.assign('/feed#real-time');
 get('newPost').onclick=get('mobilePost').onclick=()=>location.assign('/feed#compose');
 if(document.body.classList.contains('messagesPage'))get('logout').onclick=async()=>{
  try{
   const res=await fetch('/api/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})});
   if(res.ok)return location.replace('/feed');
  }catch{}
  alert('Unable to sign out. Please try again.');
 };
 document.addEventListener('visibilitychange',update);
 setInterval(update,6000);
})();

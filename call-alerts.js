// Notification-only worker. No interception or caching of app requests.
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const windows=await clients.matchAll({type:'window',includeUncontrolled:true});
  const app=windows.find(c=>['/','/feed','/messages'].includes(new URL(c.url).pathname));
  if(app){
   try{await app.focus();app.postMessage('check-incoming');return;}catch{}
  }
  await clients.openWindow('/');
 })());
});

self.addEventListener('push',event=>{
 let until=0;
 try{until=Number(event.data.json().until);}catch{}
 const current=until>Date.now();
 event.waitUntil(self.registration.showNotification(current?'Incoming BaaiChat call':'Missed BaaiChat call',{
  body:current?'Open BaaiChat to answer or decline.':'Open BaaiChat to see missed calls.',
  tag:'baaichat-incoming',icon:'/app-icon.svg',data:{until}
 }));
});

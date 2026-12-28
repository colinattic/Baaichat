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

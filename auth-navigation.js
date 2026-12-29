'use strict';
(function(){
 const routes=new Set(['/','/feed','/messages','/security','/support']);
 const base='https://baaichat.invalid';
 function safeReturn(value){
  if(typeof value!=='string'||!value.startsWith('/')||value.startsWith('//')||value.length>4096||/[\\\u0000-\u001f\u007f]/.test(value))return '/feed';
  try{
   const url=new URL(value,base);
   if(url.origin!==base||!routes.has(url.pathname))return '/feed';
   return url.pathname+url.search+url.hash;
  }catch{return '/feed';}
 }
 function path(mode,returnTo='/feed'){
  return (mode==='signup'?'/create-account':'/sign-in')+'#return='+encodeURIComponent(safeReturn(returnTo));
 }
 function current(){
  return safeReturn(location.pathname+location.search+location.hash);
 }
 function fromFragment(){
  return safeReturn(new URLSearchParams(location.hash.slice(1)).get('return'));
 }
 // Keep call invitation fragments out of request URLs, access logs and Referer headers.
 function requireSignIn(){location.replace(path('login',current()));}
 globalThis.bcAuthNavigation=Object.freeze({safeReturn,path,current,fromFragment,requireSignIn});
})();

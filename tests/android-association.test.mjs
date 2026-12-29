import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {androidAssociation,androidPackage} from '../android-association.mjs';
const fingerprint=Array.from({length:32},(_,i)=>i.toString(16).padStart(2,'0')).join(':');
const approved={BAAICHAT_ANDROID_ASSOCIATION_ENABLED:'true',BAAICHAT_ANDROID_CERT_SHA256:fingerprint};
test('Android association is off by default and fails closed on invalid certificates',()=>{
 for(const env of [{},{...approved,BAAICHAT_ANDROID_ASSOCIATION_ENABLED:'false'},{...approved,BAAICHAT_ANDROID_CERT_SHA256:''},{...approved,BAAICHAT_ANDROID_CERT_SHA256:'invalid'},{...approved,BAAICHAT_ANDROID_CERT_SHA256:fingerprint+':00'}])assert.equal(androidAssociation('www.baaichat.com',env),null);
});
test('association is restricted to the canonical site and permanent app, not debug package',()=>{
 for(const host of [undefined,'baaichat-2.onrender.com','baaichat.com','www.baaichat.com.example.com','www.baaichat.com:80','www.baaichat.com@evil.test'])assert.equal(androidAssociation(host,approved),null);
 for(const host of ['www.baaichat.com','WWW.BAAICHAT.COM:443']){
  const [link]=androidAssociation(host,approved);
  assert.deepEqual(link,{relation:['delegate_permission/common.handle_all_urls'],target:{namespace:'android_app',package_name:'com.baaichat.app',sha256_cert_fingerprints:[fingerprint.toUpperCase()]}});
  assert.equal(link.target.package_name,androidPackage);
 }
});
test('install manifest includes valid 192 and 512 raster icons and maskable icon',()=>{
 const m=JSON.parse(readFileSync(new URL('../app.webmanifest',import.meta.url)));
 assert.equal(m.id,'/');assert.equal(m.scope,'/');assert.equal(m.start_url,'/feed');assert.equal(m.display,'standalone');
 for(const [name,size,purpose] of [['app-icon-192.png',192,'any'],['app-icon-512.png',512,'any'],['app-icon-maskable.png',512,'maskable']]){
  assert.ok(m.icons.some(i=>i.src==='/'+name&&i.sizes===size+'x'+size&&i.purpose===purpose&&i.type==='image/png'));
  const b=readFileSync(new URL('../'+name,import.meta.url));assert.equal(b.subarray(1,4).toString(),'PNG');assert.equal(b.readUInt32BE(16),size);assert.equal(b.readUInt32BE(20),size);
 }
});

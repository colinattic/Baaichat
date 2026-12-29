import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createResendDelivery,createRecoveryService,normalizeEmail,EMAIL_ORIGIN} from '../recovery.mjs';
test('recovery email normalization rejects malformed and injected addresses',()=>{
 assert.equal(normalizeEmail(' Example+tag@EXAMPLE.COM '),'example+tag@example.com');
 for(const x of ['a','a@b','a..b@example.com','a@example..com','a\r\n@example.com','a@example.com,other@example.com','a@-example.com','a@evil.com\nBcc:other@example.com',null,'x'.repeat(65)+'@example.com'])assert.throws(()=>normalizeEmail(x),{status:400});
});
test('Resend delivery requires explicit activation, key and approved BaaiChat sender',async()=>{
 const base={BAAICHAT_EMAIL_ENABLED:'true',RESEND_API_KEY:'fixture_key',BAAICHAT_EMAIL_FROM:'security@baaichat.com'};
 const rejectFetch=()=>assert.fail('Disabled delivery must not make a network request');
 for(const env of [{...base,BAAICHAT_EMAIL_ENABLED:'false'},{...base,RESEND_API_KEY:''},{...base,BAAICHAT_EMAIL_FROM:'security@other.example'},{...base,BAAICHAT_EMAIL_FROM:'security@baaichat.com.evil.example'}]){
  const delivery=createResendDelivery(env,rejectFetch);assert.equal(delivery.enabled,false);await assert.rejects(delivery.send({to:'user@example.com'}),{status:503});
 }
 const captured=[];const delivery=createResendDelivery(base,async(url,opts)=>{captured.push({url,opts});return {ok:true};});
 assert.equal(delivery.enabled,true);await delivery.send({to:'user@example.com',subject:'Fixture',text:'Fixture'});
 const {url,opts}=captured[0];assert.equal(url,'https://api.resend.com/emails');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer fixture_key');
 assert.deepEqual(JSON.parse(opts.body),{from:'BaaiChat <security@baaichat.com>',to:['user@example.com'],subject:'Fixture',text:'Fixture'});
 assert.equal(EMAIL_ORIGIN,'https://www.baaichat.com');
});
test('disabled recovery fails closed and makes no database or mail requests',async()=>{
 const pool=new Proxy({},{get(){assert.fail('Disabled recovery should not access the database');}});
 const svc=createRecoveryService({pool,derivePassword:()=>assert.fail('No password hashing'),delivery:{enabled:false,send:()=>assert.fail('No email')}});
 assert.equal(svc.enabled,false);
 await assert.rejects(svc.requestReset({},'user@example.com'),{status:503});
 await assert.rejects(svc.verifyEmail({},{token:'a'.repeat(64)}),{status:503});
 await assert.rejects(svc.resetPassword({},{token:'a'.repeat(64),newPassword:'Long fixture passphrase',confirmPassword:'Long fixture passphrase'}),{status:503});
});
test('public reset request provides identical response and defers address lookup',async()=>{
 const tasks=[],pool=new Proxy({},{get(){assert.fail('No database lookup before generic response');}});
 const svc=createRecoveryService({pool,derivePassword:()=>assert.fail('No password hashing'),delivery:{enabled:true,send:()=>assert.fail('No synchronous email')},schedule:fn=>tasks.push(fn)});
 const a=await svc.requestReset({},'known@example.com'),b=await svc.requestReset({},'unknown@example.com'),c=await svc.requestReset({},'invalid-email');
 assert.deepEqual(a,b);assert.deepEqual(a,c);assert.equal(tasks.length,2);
 await assert.rejects(svc.verifyEmail({},{token:'short'}),{status:400});
 await assert.rejects(svc.resetPassword({},{token:'a'.repeat(64),newPassword:'a short one',confirmPassword:'different'}),{status:400});
});

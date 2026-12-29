import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateRegistration,ONBOARDING_POLICY_VERSION,createAccount} from '../onboarding.mjs';
import '../auth-navigation.js';
const form={displayName:'Example Person',bio:'Hello!',privateProfile:true,contactPolicy:'following',acceptedPolicies:true,policyVersion:ONBOARDING_POLICY_VERSION};
test('registration validates real profile info and preserves selected privacy controls',()=>{
 const result=validateRegistration({...form,displayName:'  Example Person  ',bio:' Hi ',red_verified:true,is_moderator:true});
 assert.deepEqual(result,{displayName:'Example Person',bio:'Hi',privateProfile:true,contactPolicy:'following'});
 assert.deepEqual(validateRegistration({...form,bio:undefined,privateProfile:false,contactPolicy:'everyone'}),{displayName:'Example Person',bio:'',privateProfile:false,contactPolicy:'everyone'});
});
test('registration rejects malformed profile fields and missing or outdated consent',()=>{
 for(const bad of [{displayName:''},{displayName:'x'.repeat(61)},{displayName:'a\u0000b'},{bio:'x'.repeat(181)},{bio:123},{privateProfile:'true'},{contactPolicy:'public'},{acceptedPolicies:false},{policyVersion:'old'}]){
  assert.throws(()=>validateRegistration({...form,...bad}),{status:400});
 }
});
test('new account creation rolls back when the profile insert fails',async()=>{
 const calls=[];
 const c={async query(sql){calls.push(sql);if(sql.includes('INSERT INTO accounts'))return {rowCount:1,rows:[{id:'11111111-1111-4111-8111-111111111111',username:'demo'}]};if(sql.includes('INSERT INTO social_profiles'))throw Error('fixture failure');return {rowCount:0,rows:[]};},release(){calls.push('release');}};
 await assert.rejects(createAccount({connect:async()=>c},'demo',{password_hash:'a'.repeat(128),salt:'fixture'},validateRegistration(form),'b'.repeat(64),'Unknown device'),/fixture failure/);
 assert.deepEqual(calls.slice(-2),['ROLLBACK','release']);
 assert.ok(!calls.some(s=>s.includes('INSERT INTO sessions')));
});
test('safe login return permits only local application routes',()=>{
 const nav=globalThis.bcAuthNavigation;
 for(const malicious of ['https://evil.example/','//evil.example/','/\\evil.example/','/sign-in','/api/account','/feed\n','/%2f%2fevil.example']){
  assert.equal(nav.safeReturn(malicious),'/feed');
 }
 assert.equal(nav.safeReturn('/messages?to=test'),'/messages?to=test');
 assert.equal(nav.safeReturn('/?audio=1#private-invite'),'/?audio=1#private-invite');
});
test('private call invitation is kept in the fragment, not the request path',()=>{
 const path=globalThis.bcAuthNavigation.path('login','/?audio=1#private-invite');
 const url=new URL(path,'https://baaichat.invalid');
 assert.equal(url.pathname,'/sign-in');assert.equal(url.search,'');
 assert.equal(new URLSearchParams(url.hash.slice(1)).get('return'),'/?audio=1#private-invite');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceLabel, issueSession, securityAction } from '../security.mjs';

const user={id:'11111111-1111-4111-8111-111111111111'};
const token='a'.repeat(64);
const sessionId='22222222-2222-4222-8222-222222222222';
const noDatabase=new Proxy({}, {get(){assert.fail('Rejected action must not access the database');}});
const noHash=()=>assert.fail('Rejected action must not hash a password');
const mockSession={security_id:sessionId,device_label:'Chrome on Mac'};
const sessionPool={async query(sql,params){
 assert.match(sql,/WHERE account_id=\$1 AND token_hash=\$2 AND expires_at>now\(\)/);
 assert.deepEqual(params,[user.id,token]);
 return {rows:[mockSession]};
}};

test('device labels retain only a broad browser and device category',()=>{
 assert.equal(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/123.45.6 Safari/537.36'),'Chrome on Mac');
 assert.equal(deviceLabel('Mozilla/5.0 (iPhone) CriOS/123 Safari/604.1'),'Chrome on iPhone');
 assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/123 Edg/123'),'Edge on Windows');
 assert.equal(deviceLabel('<script>secret-token</script>'),'Unknown browser on Unknown device');
});
test('anonymous and malformed session requests are blocked before database access',async()=>{
 await assert.rejects(securityAction(noDatabase,null,token,{action:'get'},noHash),{status:401});
 await assert.rejects(securityAction(noDatabase,user,'bad',{action:'get'},noHash),{status:401});
 await assert.rejects(securityAction(noDatabase,user,token,{action:'unsupported'},noHash),{status:400});
});
test('expired and revoked sessions cannot access security data',async()=>{
 const pool={async query(){return {rows:[]};}};
 await assert.rejects(securityAction(pool,user,token,{action:'get'},noHash),{status:401});
});
test('password change requires current password and a different strong replacement',async()=>{
 await assert.rejects(securityAction(sessionPool,user,token,{action:'change_password',currentPassword:'short',newPassword:'A different password'},noHash),{status:400});
 await assert.rejects(securityAction(sessionPool,user,token,{action:'change_password',currentPassword:'The original password',newPassword:'The original password'},noHash),{status:400});
 await assert.rejects(securityAction(sessionPool,user,token,{action:'change_password',currentPassword:'The original password',newPassword:'short'},noHash),{status:400});
});
test('the currently signed-in session cannot be revoked through the device endpoint',async()=>{
 await assert.rejects(securityAction(sessionPool,user,token,{action:'revoke',currentPassword:'The original password',id:sessionId.toUpperCase()},noHash),{status:400});
});
test('session issuance rolls back on a concurrently changed password',async()=>{
 const calls=[];
 const client={async query(sql){calls.push(sql);if(sql.includes('FOR UPDATE'))return {rows:[{password_hash:'b'.repeat(128),salt:'new',suspended_at:null}]};return {rows:[]};},release(){calls.push('release');}};
 await assert.rejects(issueSession({connect:async()=>client},user.id,{password_hash:'a'.repeat(128),salt:'old'},token,'Unknown device'),{status:409});
 assert.deepEqual(calls,['BEGIN','SELECT password_hash,salt,suspended_at FROM accounts WHERE id=$1 FOR UPDATE','ROLLBACK','release']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../messages.js',import.meta.url),'utf8');
function conversation(){
 const ui={composer:{},body:{value:'Hello'},threadStatus:{textContent:''},peer:{}};
 const row={remove(){this.removed=true}};
 let resolve,reject;
 const response=new Promise((ok,fail)=>{resolve=ok;reject=fail});
 const state={
  $:id=>ui[id],document:{hidden:false},sendError:'',pendingText:null,peer:'sam',threadVersion:1,historyRequest:0,
  currentCrypto:{},sendBusy:false,stopTyping(){},encryptionLabel(){},refresh(){},
  sendingRow:()=>row,confirmText:(node,message)=>{node.id=message.id},sendEncrypted:()=>response,
  api:async()=>({contact:{},messages:[]}),prepareEncryption(){},showTyping(){},renderHistory(){},redMark(){},
  AbortController,setTimeout,clearTimeout
 };
 vm.runInNewContext(source.slice(source.indexOf('async function refreshHistory()'),source.indexOf('async function refresh()'))+
  source.slice(source.indexOf("$('composer').onsubmit="),source.indexOf("$('body').addEventListener('keydown'")),state);
 return {ui,state,row,send:()=>ui.composer.onsubmit({preventDefault(){}}),resolve,reject};
}
test('confirmed send is shown without waiting for history and keeps a newer draft',async()=>{
 const c=conversation(),sending=c.send();
 assert.equal(c.state.sendBusy,true);
 assert.equal(c.row.id,undefined);
 c.ui.body.value='Next message';
 c.resolve({message:{id:'71'}});await sending;
 assert.equal(c.row.id,'71');
 assert.equal(c.ui.body.value,'Next message');
 assert.equal(c.state.sendBusy,false);
});
test('rejected send keeps the explanation across polls and retains the text',async()=>{
 const c=conversation(),sending=c.send();
 c.reject(Object.assign(Error('Messaging restricted'),{status:403}));await sending;
 await c.state.refreshHistory();
 assert.match(c.ui.threadStatus.textContent,/Not sent.*Messaging restricted/);
 assert.equal(c.ui.body.value,'Hello');
 assert.equal(c.row.removed,true);
});
test('network failure is unconfirmed, never marked as sent',async()=>{
 const c=conversation(),sending=c.send();
 c.reject(new TypeError('network'));await sending;
 assert.match(c.ui.threadStatus.textContent,/unconfirmed/);
 assert.equal(c.row.id,undefined);assert.equal(c.ui.body.value,'Hello');
});
test('late confirmation cannot modify a different conversation',async()=>{
 const c=conversation(),sending=c.send();
 c.state.threadVersion++;c.ui.body.value='Another draft';
 c.resolve({message:{id:'72'}});await sending;
 assert.equal(c.row.id,undefined);
 assert.equal(c.ui.body.value,'Another draft');
});

function phone(overrides={}){
 const ui={};
 const $=id=>ui[id]??={textContent:'',hidden:false,disabled:false};
 $('body').value='Unsent draft';
 const state={
  $,sendBusy:false,keyBusy:false,currentCrypto:null,needsLink:false,ownError:'',keyError:'',historyError:'',
  recording:null,stopTyping(){},navigator:{},...overrides
 };
 vm.runInNewContext(source.slice(source.indexOf('function sendState()'),source.indexOf('async function prepareEncryption')),state);
 state.encryptionLabel();
 return {state,$};
}

test('Unlinked phones can start approval by the draft and then send it explicitly',()=>{
 let opened=0;
 const {state,$}=phone({needsLink:true});
 $('deviceButton').click=()=>opened++;
 assert.equal($('send').disabled,true);
 assert.equal($('send').hidden,true);
 assert.equal($('linkHere').hidden,false);
 assert.equal($('linkHere').disabled,false);
 assert.equal($('linkHere').textContent,'Link browser');
 $('linkHere').onclick();
 assert.equal(opened,1);
 state.needsLink=false;
 state.currentCrypto={review:false};
 state.encryptionLabel();
 assert.equal($('body').value,'Unsent draft');
 assert.equal($('send').hidden,false);
 assert.equal($('send').disabled,false);
 assert.equal($('linkHere').hidden,true);
});

test('Phone actions distinguish connection errors from approval and verification',()=>{
 let retries=0;
 const {state,$}=phone({ownError:'Connection interrupted',retryMessaging:()=>retries++});
 assert.equal($('linkHere').textContent,'Retry');
 $('linkHere').onclick();
 assert.equal(retries,1);
 state.ownError='';
 state.currentCrypto={review:true};
 state.encryptionLabel();
 assert.equal($('linkHere').textContent,'Verify');
 assert.equal($('send').disabled,true);
 $('body').blur=()=>{};
 $('verifyContact').focus=()=>{};
 $('linkHere').onclick();
 assert.equal($('securityDetails').open,true);
 assert.equal($('body').value,'Unsent draft');
});

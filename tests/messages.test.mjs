import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../messages.js',import.meta.url),'utf8');
function conversation(){
 const peerActivity={id:'peerActivity',hidden:true,textContent:'',dataset:{},classList:{
  toggle(name,on){if(name==='isActive')peerActivity.green=on;}
 }};
 const ui={peerActivity,composer:{},body:{value:'Hello'},threadStatus:{textContent:''},peer:{}};
 const row={remove(){this.removed=true}};
 let resolve,reject;
 const response=new Promise((ok,fail)=>{resolve=ok;reject=fail});
 const state={
  $:id=>ui[id],document:{hidden:false},sendError:'',pendingText:null,peer:'sam',threadVersion:1,historyRequest:0,
  currentCrypto:{},browserIdentity:null,loadedMessageIds(){},updateTimeline(){},sendBusy:false,stopTyping(){},encryptionLabel(){},refresh(){},
  reactions:{page:args=>state.api('history',args)},
  replies:{current:()=>null,attach(){},finish(){}},
  sendingRow:()=>row,confirmText:(node,message)=>{node.id=message.id},sendEncrypted:()=>response,
  api:async()=>({contact:{},messages:[]}),prepareEncryption(){},showTyping(){},renderHistory(){},redMark(){},
  AbortController,setTimeout,clearTimeout
 };
 vm.runInNewContext(source.slice(source.indexOf('function withReply('),source.indexOf('const replies='))+
  source.slice(source.indexOf('function activityLabel('),source.indexOf('let activityExpiry;'))+
  source.slice(source.indexOf('async function refreshHistory()'),source.indexOf('async function refresh()'))+
  source.slice(source.indexOf("$('composer').onsubmit="),source.indexOf("$('body').addEventListener('keydown'")),state);
 return {ui,state,row,send:()=>ui.composer.onsubmit({preventDefault(){}}),resolve,reject};
}
test('chat activity follows the current peer, clears when unavailable and never overrides a draft',async()=>{
 const c=conversation(),el=c.ui.peerActivity;
 for(const [activity,expected] of [[{active:true},'Active now'],[{lastSeenMinutes:0},'Last seen recently'],
    [{lastSeenMinutes:25},'Last seen 25m ago'],[{lastSeenMinutes:90},'Last seen 1h ago'],
    [{lastSeenMinutes:3000},'Last seen 2d ago'],[null,'']]){
  c.state.api=async()=>({contact:{activity},messages:[]});
  await c.state.refreshHistory();
  assert.equal(el.hidden,!expected);
  assert.equal(el.green,activity?.active===true);
  assert.equal(el.textContent,expected);
 }
 c.state.api=async()=>{c.state.threadVersion++;return {contact:{activity:{active:true}}};};
 await c.state.refreshHistory();
 assert.equal(el.hidden,true);
 c.state.api=async()=>({contact:{activity:{active:true}},messages:[]});
 await c.state.refreshHistory();
 assert.equal(el.hidden,false);
 c.state.api=async()=>{throw new Error('Network interrupted');};
 await c.state.refreshHistory();
 assert.equal(el.hidden,true);
 assert.equal(c.ui.body.value,'Hello');
});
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

test('Explicitly removed phones can start approval by the draft and then send it explicitly',()=>{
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

test('A new signed-in browser can send a direct message without linking or modifying group keys',()=>{
 const {state,$}=phone({directOnly:true,needsLink:false});
 const self={primary_key:'original',linked:['linked'],direct:['linked','other-session']};
 const device=state.directIdentity({publicKey:'phone'},self);
 assert.deepEqual([...device.linked],['linked','other-session','phone']);
 assert.deepEqual(self.linked,['linked']);
 assert.equal(state.directIdentity({publicKey:'removed'},{...self,removed:true}),null);
 state.currentCrypto={local:device,review:false};
 state.encryptionLabel();
 assert.equal($('send').disabled,false);
 assert.equal($('send').hidden,false);
 assert.equal($('linkHere').hidden,true);
});

test('A send-time key can read a past row without becoming a permanent delivery target',()=>{
 const state={};
 vm.runInNewContext(source.slice(source.indexOf('function messageReader('),source.indexOf('async function decryptRow(')),state);
 const ctx={knownMine:['a'],knownTheirs:['b'],theirs:['b']};
 const past=state.messageReader(ctx,false,'phone');
 assert.deepEqual([...past.knownTheirs],['b','phone']);
 assert.deepEqual(ctx.knownTheirs,['b']);
 assert.deepEqual(past.theirs,['b']);
 for(const status of [{review:true},{verified:true}]){
  const trusted={...ctx,...status};
  assert.equal(state.messageReader(trusted,false,'unknown'),trusted);
 }
});

function rosterChange(failure,review=false){
 const ctx={id:'alex',local:{publicKey:'phone'},pinnedKey:'alex-primary'};
 const calls=[];
 const state={
  me:{id:'sam'},threadVersion:1,currentCrypto:ctx,
  C:{deliver:async(_,active)=>active.updated?'updated delivery':'first delivery'},
  async api(action,body){
   calls.push([action,body.encrypted]);
   if(action==='history')return {contact:{id:'alex'},self:{removed:false}};
   if(calls.length===1)throw failure;
   return {message:{id:'123'}};
  },
  prepareEncryption(){state.currentCrypto={...ctx,review,updated:true}}
 };
 vm.runInNewContext(source.slice(source.indexOf('async function sendEncrypted('),source.indexOf('let typingTimer')),state);
 return {calls,send:()=>state.sendEncrypted('alex',ctx,{type:'text',text:'hi'})};
}
test('First send to a freshly signed-in phone refreshes recipients after a definite stale-list rejection',async()=>{
 const stale=Object.assign(Error('Messaging devices changed. Refresh and try again.'),{status:409});
 const c=rosterChange(stale);
 assert.equal((await c.send()).message.id,'123');
 assert.deepEqual(c.calls,[['send','first delivery'],['history',undefined],['send','updated delivery']]);
 const verified=rosterChange(stale,true);
 await assert.rejects(verified.send(),/devices changed/);
 assert.equal(verified.calls.length,2);
});
test('Uncertain sends and other conflicts never cause a second send',async()=>{
 for(const failure of [new TypeError('connection lost'),Object.assign(Error('other conflict'),{status:409})]){
  const c=rosterChange(failure);
  await assert.rejects(c.send());
  assert.equal(c.calls.length,1);
 }
});

test('Local device check prefers the original account key, then approved devices, without approving unknown keys',()=>{
 const helpers={};
 vm.runInNewContext(source.slice(source.indexOf('function identifyBrowser('),source.indexOf('async function inspectBrowser(')),helpers);
 const check=helpers.identifyBrowser;
 const state={primary:'home',devices:[{key:'phone'}]};
 const home={publicKey:'home',privateKey:{}},phone={publicKey:'phone',privateKey:{}};
 const other={publicKey:'new',privateKey:{}};
 assert.equal(check(state,home,home).role,'original');
 assert.equal(check(state,other,home).identity,home);
 assert.equal(check(state,home,null).identity,home);
 assert.equal(check(state,phone,other).role,'linked');
 assert.equal(check(state,other,{publicKey:'home'}).identity,null);
 assert.equal(check(state,other,other).role,'separate');
});

test('Earlier message recovery cannot request a linking code or send a message',()=>{
 const recovery=source.slice(source.indexOf('function recoveryOptions()'),source.indexOf('async function decryptRow('));
 assert.match(recovery,/inspectBrowser\(run\)/);
 assert.doesNotMatch(recovery,/device_request|device_challenge|device_confirm|sendEncrypted|requestSubmit|deviceView\(/);
});

test('loading earlier history keeps older direct messages through polls, deletes and test expiry',()=>{
 const pages=[],history={querySelector:()=>null};
 const state={$:()=>history,currentCrypto:null,deletionEpoch:0,renderHistory:items=>pages.push(Array.from(items,m=>m.id))};
 const start=source.indexOf('let timeline=null;');
 vm.runInNewContext(source.slice(start,source.indexOf('function renderHistory(',start)),state);
 const old=new Date(Date.now()-90*86400000).toISOString();
 const message=id=>({id,created_at:old,expires_at:null});
 const latest={messages:[message('102')],hasMore:true};
 state.updateTimeline(latest);
 state.updateTimeline({messages:[message('1'),{...message('2'),expires_at:old},message('3')],hasMore:false},true);
 assert.deepEqual(pages.at(-1),['1','3','102']);
 state.updateTimeline(latest);
 assert.deepEqual(pages.at(-1),['1','3','102']);
 state.updateTimeline({...latest,missing:['3']});
 assert.deepEqual(pages.at(-1),['1','102']);
});

test('replies only link to earlier canonical message IDs, including bigint IDs',()=>{
 const {earlierReplyId:valid}=conversation().state;
 assert.equal(valid('999999999999999999','1000000000000000000'),true);
 assert.equal(valid('9007199254740992','9007199254740993'),true);
 for(const id of [undefined,null,2,'','0','-3','03','1"','1.0','1e2','19','20','88888888888888888888']){
  assert.equal(valid(id,'19'),false);
 }
});
test('an encrypted reply carries only a reference and attaches after confirmation',async()=>{
 const c=conversation(),target={id:'8',snippet:'never send this'},events=[];
 c.state.replies={current:()=>target,attach:(row,id)=>events.push([row.id,id]),finish:r=>events.push(r)};
 let sent;
 const deliver=c.state.sendEncrypted;
 c.state.sendEncrypted=(name,ctx,value)=>{sent=value;return deliver()};
 const pending=c.send();
 assert.deepEqual({...sent},{type:'text',text:'Hello',replyTo:'8'});
 assert.deepEqual(events,[]);
 c.resolve({message:{id:'9'}});await pending;
 assert.deepEqual(events,[['9','8'],target]);
 for(const type of ['voice','attachment']){
  const value={type,data:'bytes'};
  assert.deepEqual({...c.state.withReply(value,target)},{...value,replyTo:'8'});
  assert.equal(c.state.withReply(value,null),value);
 }
});
test('a failed reply keeps the selected message and draft',async()=>{
 const c=conversation();
 let cleared=false;
 c.state.replies={current:()=>({id:'1'}),finish(){cleared=true}};
 const pending=c.send();c.reject(Error('offline'));await pending;
 assert.equal(cleared,false);assert.equal(c.ui.body.value,'Hello');
});

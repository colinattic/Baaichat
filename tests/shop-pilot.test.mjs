import {test} from 'node:test';
import assert from 'node:assert/strict';
import {social} from '../social.mjs';
import {reserveClipBytes,MAX_CLIP} from '../clips.mjs';

test('listing prices must be positive whole cents and descriptions are required',async()=>{
 for(const priceCents of [0, -1, 0.5, "20",null,100000000]){
  await assert.rejects(social({}, {}, {action:'post',body:'Book',priceCents}),{status:400});
 }
 await assert.rejects(social({}, {}, {action:'post',body:'  ',priceCents:1}),{status:400});
});
test('ordinary sellers cannot grant a featured placement',async()=>{
 const pool={query:async()=>({rowCount:1})};
 await assert.rejects(social(pool,{}, {action:'feature_listing',postId:'1',active:true}),{status:403});
});
test('clip pilot rejects over-budget reservations and invalid settings',async()=>{
 assert.equal(MAX_CLIP,15000000);
 const pool={query:async(sql,args)=>{
  assert.deepEqual(args,[200000,1000000]);
  return {rowCount:0};
 }};
 await reserveClipBytes(pool,1,'');
 await assert.rejects(reserveClipBytes(pool,200000,'1'),{status:429});
 await assert.rejects(reserveClipBytes(pool,1,'0'),{status:429});
 await assert.rejects(reserveClipBytes(pool,1,'bad'),{status:503});
});

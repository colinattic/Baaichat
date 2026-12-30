import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectClip, uploadClip, readClip, clipStorage, MAX_CLIP } from '../clips.mjs';

// Minimal ISO BMFF metadata with a variable-length mdat, no media fixture required.
function video(size, seconds=10) {
  const b=Buffer.alloc(size);
  function box(offset,type,length) {
    b.writeUInt32BE(length,offset);
    b.write(type,offset+4);
  }
  box(0,'ftyp',16);
  box(16,'moov',100);
  box(24,'mvhd',28);
  box(52,'trak',64);
  box(60,'mdia',56);
  box(68,'mdhd',28);
  for (const p of [24,68]) {
    b.writeUInt32BE(1000,p+20);
    b.writeUInt32BE(seconds*1000,p+24);
  }
  box(96,'hdlr',20);
  b.write('vide',112);
  box(116,'mdat',size-116);
  return b;
}

test('B-Clips accept exactly 50 MB and keep the three-minute limit', async () => {
  assert.equal(MAX_CLIP,50_000_000);
  assert.equal(inspectClip(video(MAX_CLIP,180)),180);
  assert.throws(()=>inspectClip(video(128,181)),/180 seconds/);
  const oversized=Buffer.alloc(MAX_CLIP+1);
  for (const type of ['video/mp4','video/quicktime','video/webm']) {
    await assert.rejects(uploadClip(null,{},'',oversized,type),/50 MB/);
  }
});

test('an account at the old cap can upload, and the new personal and shared limits apply separately', async () => {
  let personal=30_000_000, total=80_000_000, inserted=0;
  const actor={id:'tester'};
  const client={
    async query(sql,params) {
      if (sql.includes(' AS personal')) return {rows:[{personal,total}]};
      if (sql.includes(' AS used')) {
        assert.deepEqual(params,[actor.id]);
        return {rows:[{used:String(personal)}]};
      }
      if (sql.startsWith('INSERT')) return {rowCount:1,rows:[{id:String(++inserted)}]};
    },
    release(){}
  };
  const pool={connect:async()=>client,query:client.query};
  assert.deepEqual(await clipStorage(pool,actor),{used:personal,limit:150_000_000});
  const clip=video(MAX_CLIP);
  const publish=()=>uploadClip(pool,actor,'',clip);
  await publish();
  personal=100_000_000;
  total=250_000_000;
  await publish();
  personal++;
  await assert.rejects(publish(),{status:429,message:/150 MB/});
  personal--;
  total++;
  await assert.rejects(publish(),{status:429,message:/shared storage/});
  assert.equal(inserted,2);
});

test('video reads cover the exact requested range in bounded slices and stop if access changes',async()=>{
  let allowed=true;
  const pool={async query(sql,params){
    if (sql.includes('octet_length')) return {rowCount:1,rows:[{length:MAX_CLIP,kind:'video/mp4'}]};
    assert.match(sql,/bc_can_view/);
    if (!allowed) return {rowCount:0};
    const [, ,from,size]=params;
    assert.ok(size<=2_000_000);
    return {rowCount:1,rows:[{bytes:Buffer.alloc(size,from%256)}]};
  }};
  const actor={id:'tester'};
  const range=await readClip(pool,'1',actor,'bytes=100-2000100');
  const parts=[];
  for await (const part of range.stream()) parts.push(part);
  assert.deepEqual(parts.map(b=>[b.length,b[0]]),[[2_000_000,101],[1,2_000_101%256]]);
  const full=(await readClip(pool,'1',actor)).stream();
  await full.next();
  allowed=false;
  await assert.rejects(full.next(),{status:404});
});

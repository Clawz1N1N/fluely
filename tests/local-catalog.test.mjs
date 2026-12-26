import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {matches,variants,repository,searchHub} from '../src/lib/overlay/local-catalog.ts';

const catalog=JSON.parse(readFileSync('src/lib/overlay/local-catalog-data.json'));
const speech=catalog.filter(m=>m.kind==='gguf-asr');
const filters={query:'',lang:'',maxMB:0,minSpeed:0,sort:''};
test('Piper filters each voice by its language and excludes unmatched configuration files',()=>{
  const voices=catalog.filter(m=>m.kind==='piper');
  const uk=matches(voices,{...filters,lang:'uk'});
  assert.ok(uk.length>=6&&uk.every(v=>v.name.startsWith('uk_UA')));
  assert.deepEqual(variants({...voices[0],files:[uk[0].files[0]]}),[]);
});

test('catalog weights use pinned commits and LFS digests, with matched projectors',()=>{
  assert.ok(speech.length>=73);
  for(const m of catalog){
    assert.match(m.revision,/^[a-f0-9]{40}$/);
    assert.ok(variants(m).length);
    for(const v of variants(m)){
      assert.equal(v.files.length,['vision','piper'].includes(m.kind)?2:1);
      if(m.kind==='piper')assert.equal(v.files[1][0],v.files[0][0]+'.json');
      if(m.kind==='vision')assert.match(v.files[1][0],/mmproj/i);
      for(const [name,size,sha] of v.files){assert.ok(size>1024);assert.match(sha,name.endsWith('.onnx.json')?/^[a-f0-9]{40}$/:/^[a-f0-9]{64}$/);}
    }
  }
});
test('language, benchmark and total size filters apply to the actual variant',()=>{
  const list=matches(speech,{...filters,lang:'uk',maxMB:750,minSpeed:10,sort:'speed'});
  assert.ok(list.length>=2);
  assert.ok(list.every(m=>m.lang.includes('uk')&&m.speed>=10&&m.size<=750e6));
  assert.ok(list.every((m,i)=>!i||list[i-1].speed>=m.speed));
  const [ultra]=matches(list.map(m=>m.repo),{...filters,query:'parakeet-ultra'});
  assert.equal(ultra.repo.wer.uk,5.71);
  assert.equal(ultra.speed,11.47);
  const [vision]=matches(catalog.filter(m=>m.kind==='vision'),filters);
  assert.equal(matches([vision.repo],{...filters,maxMB:vision.files[0][1]/1e6}).some(m=>m.files[0]===vision.files[0]),false);
  const uk=matches(catalog.filter(m=>m.kind==='stt'),{...filters,lang:'uk'});
  assert.ok(uk.length&&uk.every(v=>!v.name.includes('.en')));
});
test('HF search respects language and cursor and ignores unpinned or split files',async t=>{
  const m=speech[0];
  const meta={id:m.id,sha:m.revision,siblings:['a-0001-of-0002.gguf','../file.gguf','README.md','sample.gguf'].map(rfilename=>({rfilename,size:4000,lfs:{sha256:'b'.repeat(64)}}))};
  assert.equal(repository(m.kind,{...meta,sha:'main'}),null);
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://huggingface.co');
    if(u.pathname==='/api/models'){
      assert.deepEqual(u.searchParams.getAll('filter'),['gguf','en']);
      assert.equal(u.searchParams.get('cursor'),'abc');
      return Response.json([{id:m.id}],{headers:{link:'<https://huggingface.co/api/models?cursor=def>; rel="next"'}});
    }
    return Response.json(meta);
  });
  const page=await searchHub(m.kind,'granite','en','abc',speech,new AbortController().signal);
  assert.equal(page.next,'def');
  assert.deepEqual(page.models[0].files.map(([name])=>name),['sample.gguf']);
});

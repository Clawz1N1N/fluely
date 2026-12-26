import {DatabaseSync} from 'node:sqlite';
import {writeFileSync,mkdtempSync,unlinkSync,rmdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const path=mkdtempSync(join(tmpdir(),'fluely-index-'))+'/';
const source=await fetch('https://github.com/handy-computer/transcribe.cpp/releases/download/v0.4.0/catalog.db');
if(!source.ok)throw Error('catalog.db '+source.status);
const bytes=Buffer.from(await source.arrayBuffer());
if(createHash('sha256').update(bytes).digest('hex')!=='bfee105fb245820fe46460792d7404d1780a76336271b547c3baefac9da636d6')throw Error('Catalog checksum');
writeFileSync(path+'catalog.db',bytes);
const db=new DatabaseSync(path+'catalog.db',{readOnly:true});
const query=(q,...args)=>db.prepare(q).all(...args);
const rows=query("select * from models join capabilities using (variant) where capability='transcribe' and supported=1 order by display_name");
let list=rows.map(m=>{
 const lang=[...new Set(query('select lang from model_languages where variant=?',m.variant).map(r=>r.lang.split('-')[0]))];
 const scores=query("select dataset_id,err_pct,quant from accuracy where variant=? and metric='wer' and dataset_id like 'fleurs-%' order by quant",m.variant);
 const rates=query("select quant,xrt_wall,sample from speed where variant=? and machine='ryzen-4750u' and backend='cpu' order by sample",m.variant);
 return {kind:'gguf-asr',name:m.display_name,id:m.published_repo,lang,license:m.license_spdx,
   wer:Object.fromEntries(scores.filter(r=>r.quant==='Q8_0'&&r.err_pct!=null).map(r=>[r.dataset_id.slice(7),r.err_pct])),
   rates:Object.fromEntries(rates.filter(r=>r.xrt_wall&&['dots','ru-long','uk-long','ar-long','zh-long','ja-long','ko-long','vi-long'].includes(r.sample)).map(r=>[r.quant,[r.xrt_wall,r.sample]]))};
});
db.close();
unlinkSync(path+'catalog.db');
rmdirSync(path);
const common=list.find(e=>e.id.endsWith('/whisper-large-v3-gguf')).lang;
list.push({kind:'stt',name:'Whisper.cpp',id:'ggerganov/whisper.cpp',lang:common,license:'MIT'});
for(const id of ['Qwen/Qwen2.5-0.5B-Instruct-GGUF','Qwen/Qwen2.5-1.5B-Instruct-GGUF','Qwen/Qwen3-0.6B-GGUF','Qwen/Qwen3-1.7B-GGUF','Qwen/Qwen3-4B-GGUF','ggml-org/gemma-3-1b-it-GGUF','ggml-org/SmolVLM-256M-Instruct-GGUF','ggml-org/SmolVLM2-500M-Video-Instruct-GGUF','ggml-org/gemma-3-4b-it-GGUF','ggml-org/Qwen2.5-VL-3B-Instruct-GGUF']){
 list.push({kind:/VLM|VL-|gemma-3-4/.test(id)?'vision':'brain',name:id.split('/')[1].replace(/-GGUF$/i,''),id,lang:[]});
}
list.push({kind:'piper',name:'Piper',id:'rhasspy/piper-voices',lang:[]});
let i=0;
async function load(){
 while(i<list.length){
 const item=list[i++];
 try{
  const r=await fetch('https://huggingface.co/api/models/'+item.id+'?blobs=true',{signal:AbortSignal.timeout(28000)});
  if(!r.ok)throw Error(r.status);
 const data=await r.json();
 item.id=data.id;item.revision=data.sha;
 item.license??=data.cardData?.license??'';
 if(!item.lang.length)item.lang=[data.cardData?.language??[]].flat();
  if(item.kind==='piper'){
   item.files=data.siblings.filter(s=>s.lfs?.sha256&&s.rfilename.endsWith('.onnx')).flatMap(s=>{
     const cfg=data.siblings.find(f=>f.rfilename===s.rfilename+'.json');
     if(!cfg?.blobId)throw Error('Missing voice config');
     return [[s.rfilename,s.size,s.lfs.sha256],[cfg.rfilename,cfg.size,cfg.blobId]];
   });
   item.lang=[...new Set(item.files.map(f=>f[0].split('/')[0]))];
   continue;
 }
 const files=data.siblings.filter(s=>s.lfs?.sha256&&s.size&&(item.kind==='stt'?/^ggml-[\w.\-]+\.bin$/.test(s.rfilename)&&!s.rfilename.includes('tdrz'):/\.gguf$/i.test(s.rfilename)&&!s.rfilename.includes('-of-')));
 item.files=files.map(s=>[s.rfilename,s.size,s.lfs.sha256]);
 if(!item.files.length||item.kind==='vision'&&!item.files.some(a=>/mmproj/i.test(a[0])))throw Error('no files');
 } catch(e){console.log('skip',item.id,e.message);item.files=[]}
 }
}
await Promise.all(Array.from({length:4},load));
if(list.length!==85||list.some(x=>!x.files?.length))throw Error('Incomplete snapshot');
writeFileSync('src/lib/overlay/local-catalog-data.json',JSON.stringify(list)+'\n');
console.log('models',list.length,'files',list.flatMap(e=>e.files).length);

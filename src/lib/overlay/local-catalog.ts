import type {LocalEngineKind} from './local-engine-client';
type Kind=LocalEngineKind|'piper';

export type Weight = [name:string, bytes:number, digest:string];
export interface Repository {
  kind:Kind; name:string; id:string; revision:string; license:string; lang:string[];
  wer?:Record<string,number>; rates?:Record<string,[number,string]>; files:Weight[];
}
export interface Filters { query:string; lang:string; maxMB:number; minSpeed:number; sort:string }
const featured=['parakeet ultra','parakeet-tdt-0.6b-v3','nemotron-3.5-asr-streaming-0.6b','canary-1b-v2','whisper-large-v3','whisper large-v3-turbo','whisper-medium','whisper-small','moonshine-tiny-uk','qwen3-asr-0.6b'];
const rank=(name:string)=>(featured.indexOf(name.toLowerCase())+1||100);
const quant=(name:string)=>name.match(/(?:^|[-.\/_])((?:I?Q\d[\w]*|BF16|F16|FP16))\.gguf$/i)?.[1].toUpperCase();
const projector=(file:Weight)=>/mmproj/i.test(file[0]);
const normalize=(s:string)=>s.toLowerCase().replace(/[\s_.-]+/g,'');
export function variants(repo:Repository) {
  const projections=repo.files.filter(projector);
  if(repo.kind==='vision'&&!projections.length)return [];
  const byName=new Map(repo.files.map(f=>[f[0],f]));
  return repo.files.filter(f=>!projector(f)&&(repo.kind!=='piper'||f[0].endsWith('.onnx')&&byName.has(f[0]+'.json'))).map(file=>{
    const q=quant(file[0]);
    const extra=repo.kind==='piper'?byName.get(file[0]+'.json'):repo.kind==='vision'?(projections.find(p=>q&&quant(p[0])===q)??projections[0]):undefined;
    const files=extra?[file,extra]:[file];
    const [speed,sample]=repo.rates?.[q??'']??[];
    const name=repo.kind==='piper'?file[0].split('/').pop()!.slice(0,-5):repo.kind==='stt'?file[0].replace(/^ggml-/i,'Whisper ').replace(/\.bin$/i,''):repo.name;
    const detected=repo.kind==='piper'?name.match(/^([a-z]{2,3})[_-]/i)?.[1].toLowerCase():undefined;
    const lang=detected?[detected]:repo.kind==='stt'&&/\.en[.-]/i.test(file[0])?['en']:
      repo.kind==='stt'&&!/large-v3/i.test(file[0])?repo.lang.filter(l=>l!=='yue'):repo.lang;
    return {repo,name,lang,files,q,speed,sample,size:files.reduce((s,f)=>s+f[1],0)};
  });
}
export function matches(repos:Repository[],filter:Filters) {
  const {query,lang,maxMB,minSpeed,sort}=filter;
  const result=repos.flatMap(variants).filter(m=>
    (!lang||m.lang.includes(lang))&&(!maxMB||m.size<=maxMB*1e6)&&(!minSpeed||(m.speed??0)>=minSpeed)
    &&normalize([m.name,m.repo.id,m.files[0][0]].join(' ')).includes(normalize(query)));
  const priority=(m:typeof result[number])=>m.q===(m.repo.kind==='gguf-asr'?'Q8_0':'Q4_K_M')?0:1;
  return result.sort((a,b)=>{
    if(sort==='size')return a.size-b.size;
    if(sort==='speed')return (b.speed??0)-(a.speed??0)||a.size-b.size;
    if(sort==='wer'&&lang)return (a.q==='Q8_0'?a.repo.wer?.[lang]??Infinity:Infinity)-(b.q==='Q8_0'?b.repo.wer?.[lang]??Infinity:Infinity)||priority(a)-priority(b);
    if(sort==='name')return a.name.localeCompare(b.name)||a.size-b.size;
    return priority(a)-priority(b)||rank(a.name)-rank(b.name);
  });
}

const api='https://huggingface.co/api/models';
const validId=/^[\w-][\w.-]*\/[\w-][\w.-]*$/;
interface Metadata {
  id:string; sha:string; cardData?:{language?:string|string[];license?:string};
  siblings?:{rfilename:string;size:number;blobId?:string;lfs?:{sha256:string}}[];
}
export function repository(kind:Kind,data:Metadata,known?:Repository):Repository|null {
  if(!validId.test(data.id)||!/^[a-f0-9]{40}$/i.test(data.sha))return null;
  const files:Weight[]=[];
  for(const {rfilename:name,size,lfs,blobId} of data.siblings??[]) {
    if(name.length>360||name.split('/').some(p=>!/^[-\w\p{L}][\w.\p{L}-]{0,179}$/u.test(p)||p.endsWith('.')))continue;
    if(kind==='piper'&&name.endsWith('.onnx.json')){
      const hash=lfs?.sha256??blobId;
      if(hash&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)&&size>=2&&size<=4194304)files.push([name,size,hash]);
      continue;
    }
    if(!lfs?.sha256||!/^[a-f0-9]{64}$/i.test(lfs.sha256)||!Number.isSafeInteger(size)||size<1024||size>512*1024**3)continue;
    if(kind==='piper'?!name.endsWith('.onnx'):kind==='stt'?!/(^|\/)ggml-[\w.-]+\.bin$/i.test(name):(!/\.gguf$/i.test(name)||/-of-\d+\.gguf$/i.test(name)))continue;
    if(kind!=='vision'&&/mmproj/i.test(name))continue;
    files.push([name,size,lfs.sha256]);
  }
  if(!files.some(f=>!projector(f))||(kind==='vision'&&!files.some(projector)))return null;
  const lang=[data.cardData?.language??[]].flat().filter(l=>typeof l==='string').map(l=>l.toLowerCase().split('-')[0]);
  const license=data.cardData?.license;
  return {id:data.id,kind,revision:data.sha,files,name:known?.name??data.id.split('/')[1],lang:known?.lang.length?known.lang:[...new Set(lang)],
    license:typeof license==='string'?license:known?.license??'',wer:known?.wer,rates:known?.revision===data.sha?known?.rates:undefined};
}
export async function searchHub(kind:Kind,query:string,lang:string,cursor:string,known:Repository[],signal:AbortSignal) {
  const get=async(url:string)=>{
    const r=await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(!r.ok)throw Error('Hugging Face HTTP '+r.status);
    return r;
  };
  let next='',ids:string[]=[query.trim()];
  if(!validId.test(ids[0])) {
    const params=new URLSearchParams({limit:'12',sort:'downloads',search:query.trim()||(kind==='stt'?'whisper.cpp':kind==='piper'?'piper':'')});
    if(kind!=='stt'&&kind!=='piper')params.append('filter','gguf');
    if(lang)params.append('filter',lang);
    params.set('pipeline_tag',kind==='piper'?'text-to-speech':kind==='vision'?'image-text-to-text':kind==='brain'?'text-generation':'automatic-speech-recognition');
    if(cursor)params.set('cursor',cursor);
    const r=await get(api+'?'+params);
    ids=(await r.json()).map((m:Metadata)=>m.id).filter((id:string)=>validId.test(id)).slice(0,12);
    const link=r.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    if(link)next=new URL(link,api).searchParams.get('cursor')??'';
  }
  const results:(Repository|null)[]=Array(ids.length).fill(null);
  let index=0,failed=0,error:unknown;
  async function worker(){
    while(index<ids.length) {
      const i=index++;
      try{
        const data:Metadata=await (await get(api+'/'+ids[i]+'?blobs=true')).json();
        results[i]=repository(kind,data,known.find(m=>m.id===data.id));
      }catch(e){if(signal.aborted)throw e;failed++;error=e;}
    }
  }
  await Promise.all(Array.from({length:3},worker));
  if(error&&failed===ids.length)throw error;
  return {models:results.filter((m):m is Repository=>!!m),next,failed};
}

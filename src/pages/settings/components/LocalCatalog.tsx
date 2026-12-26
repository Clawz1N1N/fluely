/// <reference lib="es2021.intl" />
import {useEffect,useMemo,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {Download,Search,Library,Globe} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {matches,searchHub,type Repository,type Weight} from '@/lib/overlay/local-catalog';
import data from '@/lib/overlay/local-catalog-data.json';

const index=data as unknown as Repository[];
const languages=[...new Set(['uk','en','ru',...index.flatMap(m=>m.lang).sort()])];
const field='min-w-0 rounded-lg border bg-background px-2.5 py-2 text-sm';
const button=field+' hover:bg-accent disabled:opacity-50';
type Props={kind:Repository['kind'];disabled:boolean;selected:string;install:(model:Repository,files:Weight[])=>void};
export default function LocalCatalog({kind,disabled,selected,install}:Props){
  const {language,t}=useI18n();
  const [hub,setHub]=useState(false);
  const [query,setQuery]=useState(''),[lang,setLang]=useState('');
  const [maxMB,setMax]=useState(''),[minSpeed,setMin]=useState(''),[sort,setSort]=useState('');
  const [remote,setRemote]=useState<Repository[]>([]),[next,setNext]=useState(''),[cursor,setCursor]=useState('');
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const [limit,setLimit]=useState(20);
  const [progress,setProgress]=useState<{name:string;received:number;total:number}>();
  useEffect(()=>{
    let active=true;
    const off=listen<{kind:string;name:string;received:number;total:number}>('local-model-download',({payload})=>{
      if(active&&payload.kind===kind)setProgress(payload);
    });
    void off.catch(()=>{});
    return ()=>{active=false;void off.then(stop=>stop()).catch(()=>{});};
  },[kind]);
  useEffect(()=>{if(!disabled)setProgress(undefined);},[disabled]);
  const names=useMemo(()=>new Intl.DisplayNames([language],{type:'language'}),[language]);
  const known=useMemo(()=>index.filter(m=>m.kind===kind),[kind]);
  const asr=kind==='gguf-asr';
  useEffect(()=>{
    if(!hub)return;
    const controller=new AbortController();
    setLoading(true);setError('');setNext('');
    if(!cursor)setRemote([]);
    const timer=setTimeout(async()=>{
      const timeout=setTimeout(()=>controller.abort('timeout'),30000);
      try{
        const result=await searchHub(kind,query,lang,cursor,known,controller.signal);
        if(controller.signal.aborted)return;
        setRemote(prev=>cursor?[...prev,...result.models.filter(m=>!prev.some(p=>p.id===m.id))]:result.models);
        setNext(result.next);
        if(result.failed)setError('Some repositories could not be loaded.');
      }catch(e){
        if(!controller.signal.aborted)setError(String(e));
        else if(controller.signal.reason==='timeout')setError('Search timed out');
      }finally{
        clearTimeout(timeout);
        if(!controller.signal.aborted||controller.signal.reason==='timeout')setLoading(false);
      }
    },cursor?0:450);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[kind,hub,query,lang,cursor,known]);
  const rows=useMemo(()=>matches(hub?remote:known,{query:hub?'':query,lang,maxMB:Number(maxMB),minSpeed:Number(minSpeed),sort}),[hub,remote,known,query,lang,maxMB,minSpeed,sort]);
  const reset=()=>{setCursor('');setLimit(20);};
  return <section data-local-catalog={kind} className="space-y-3 rounded-xl border bg-muted/20 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><Library size={16}/>{t('Model catalog')} · {rows.length}</h4>
      <button type="button" data-hub aria-pressed={hub} className={button+' flex items-center gap-2'} onClick={()=>{reset();setHub(!hub);setQuery('');setError('');}}><Globe size={15}/>{t(hub?'Back to catalog':'Add from Hugging Face')}</button>
    </div>
    <div className="flex flex-wrap gap-2">
      <label className={field+' flex min-w-40 flex-1 items-center gap-2'}><Search size={15}/><input type="search" className="min-w-0 flex-1 bg-transparent outline-none" value={query} onChange={e=>{reset();setQuery(e.target.value);}} placeholder={t(hub?'Name or owner/repository':'Search models')}/></label>
      <select className={field+' max-w-48'} aria-label={t('Supported languages')} value={lang} onChange={e=>{reset();setLang(e.target.value);if(!e.target.value&&sort==='wer')setSort('');}}>
        <option value="">{t('All languages')}</option>
        {languages.map(code=><option value={code} key={code}>{/^[a-z]{2,3}$/.test(code)?names.of(code):code} · {code}</option>)}
      </select>
      <select aria-label={t('Sort models')} className={field} value={sort} onChange={e=>setSort(e.target.value)}>
        <option value="">{t('Featured')}</option><option value="name">{t('Name')} A–Z</option><option value="size">{t('Smallest first')}</option>
        {asr&&<option value="speed">{t('Fastest first')}</option>}{asr&&lang&&<option value="wer">{t('Lowest WER')} · {lang}</option>}
      </select>
    </div>
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      <label>{t('Max size, MB')} <input type="number" min="0" placeholder="∞" className={field+' w-24 text-foreground'} value={maxMB} onChange={e=>setMax(e.target.value)}/></label>
      {asr&&<label>{t('Min speed, ×')} <input type="number" min="0" step="0.1" placeholder="0" className={field+' w-20 text-foreground'} value={minSpeed} onChange={e=>setMin(e.target.value)}/></label>}
      <button className="underline" onClick={()=>{reset();setLang('');setQuery('');setMin('');setMax('');setSort('');}}>{t('Reset filters')}</button>
    </div>
    {asr&&<p className="text-xs text-muted-foreground">{t('CPU speed vs real time on Ryzen 4750U. FLEURS WER for Q8_0 only. Lower error is better. Missing data is not scored.')}</p>}
    {hub&&<p className="text-xs text-muted-foreground">{t('Public weights only. Check the architecture and license before loading. Filters and sorting apply to loaded results.')}</p>}
    {error&&<p role="alert" className="text-sm text-destructive">{t(error)}</p>}
    {progress&&disabled&&progress.received<progress.total&&<div role="status" className="space-y-1 break-all text-sm">
      <p>{t('Downloading model')} {progress.received?Math.floor(progress.received/progress.total*100)+'%':'…'} — {progress.name}</p>
      <progress className="w-full" value={progress.received||undefined} max={progress.total}/>
      <button className={button} onClick={()=>void invoke('cancel_catalog_download').catch(e=>setError(String(e)))}>{t('Cancel')}</button>
    </div>}
    <div className="max-h-96 divide-y overflow-auto rounded-lg border bg-background" key={[query,lang,sort,hub,maxMB,minSpeed].join('|')}>
      {rows.slice(0,limit).map(({repo,files,name,size,speed,sample,lang:codes,q})=>{
        const file=files[0];
        const active=selected.endsWith(file[2].slice(0,12)+'-'+file[0].split('/').pop());
        const stats=[...new Set([lang,'uk','en','ru',...codes.slice(0,3)])].filter(l=>l&&codes.includes(l)).slice(0,3).map(l=>l.toUpperCase()+(q==='Q8_0'&&repo.wer?.[l]!=null?' '+repo.wer[l]+'%':''));
        return <div key={repo.id+file[0]} className="flex flex-wrap items-center justify-between gap-2 p-3 hover:bg-muted/40">
          <details className="min-w-0 flex-[1_1_200px] text-xs text-muted-foreground">
            <summary className="cursor-pointer break-words">
              <span className="text-sm font-medium text-foreground">{name}</span> {q}
              <span className="mt-1 block tabular-nums">{[...stats,codes.length>stats.length?'+'+(codes.length-stats.length):'',speed?speed+'× · '+sample:'',repo.license].filter(Boolean).join('  ·  ')}</span>
            </summary>
            <div className="mt-2 break-all">{repo.id}<br/>{files.map(f=>f[0]).join(' + ')}<br/>{codes.join(', ')||t('Language not specified')}</div>
          </details>
          <button className={button+' flex items-center gap-2 tabular-nums'} title={file[0]} data-weight={file[0]} disabled={disabled||active} onClick={()=>{
            setProgress({name:file[0],received:0,total:size});
            install(repo,files);
          }}>
            <Download size={14}/>{active?t('Selected'):t('Download')} · {size>=1e9?(size/1e9).toFixed(2)+' GB':Math.ceil(size/1e6)+' MB'}
          </button>
        </div>;
      })}
      {!rows.length&&!loading&&<p className="p-3 text-sm">{t('No matching model files')}</p>}
      {loading&&<p role="status" className="p-3 text-sm">{t('Searching Hugging Face…')}</p>}
      {(limit<rows.length||hub&&next)&&<button className={button+' w-full'} disabled={loading} onClick={()=>limit<rows.length?setLimit(limit+20):setCursor(next)}>{t('Load more')}</button>}
    </div>
  </section>;
}

import {useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getCurrentWebviewWindow} from '@tauri-apps/api/webviewWindow';
import {useI18n} from '@/lib/i18n';

type Update = {id:string; ended?:boolean; frames?:number; text?:string; done?:boolean; error?:string};
const button='rounded border border-current/30 px-2 py-1 disabled:opacity-40';
const field='min-w-0 rounded border border-current/30 bg-transparent p-1';
export function LiveScreen({mobile=false,disabled=false,inactive=false}:{mobile?:boolean;disabled?:boolean;inactive?:boolean}){
  const {t}=useI18n();
  const [open,setOpen]=useState(false),[active,setActive]=useState(false);
  const [frames,setFrames]=useState(0),[reply,setReply]=useState(''),[error,setError]=useState('');
  const [model,setModel]=useState('gemini-4-live'),[question,setQuestion]=useState('');
  const secret=useRef<HTMLInputElement>(null);
  const session=useRef('');
  const off=useRef<(()=>void)|undefined>(undefined);
  const stop=async()=>{
    if(!session.current)return;
    session.current='';
    off.current?.();
    setActive(false);
    await invoke('stop_live').catch(e=>setError(String(e)));
    if(mobile)await invoke('plugin:fluely-mobile|end_video').catch(e=>setError(String(e)));
  };
  useEffect(()=>()=>{void stop()},[]);
  useEffect(()=>{if(inactive){void stop();setOpen(false);setReply('');setQuestion('');setError('');}},[inactive]);
  const submit=async()=>{
    const query=question.trim();
    if(!query||disabled||inactive||(active&&!frames)||(!active&&session.current))return;
    setError('');
    if(active){
      try{await invoke('ask_live',{question:query});setQuestion('');}
      catch(e){setError(String(e));}
      return;
    }
    const key=secret.current?.value.trim();
    if(!key){setError(t('Enter a Gemini API key'));return;}
    if(secret.current)secret.current.value='';
    const id=crypto.randomUUID();
    session.current=id;setActive(true);setFrames(0);setReply('');
    try{
      const unlisten=await getCurrentWebviewWindow().listen<Update>('fluely-live',({payload:p})=>{
        if(p.id!==id||session.current!==id)return;
        if(p.frames)setFrames(p.frames);
        if(p.text||p.done)setReply(prev=>(prev+(p.text??'')+(p.done?'\n':'')).slice(-8000));
        if(p.ended){setError(p.error??t('Live session ended'));setActive(false);session.current='';off.current?.();}
      });
      if(session.current!==id){unlisten();return;}
      off.current=unlisten;
      if(mobile){
        await invoke('plugin:fluely-mobile|begin_video');
        if(session.current!==id){await invoke('plugin:fluely-mobile|end_video');return;}
      }
      await invoke('start_live',{id,key,model:model.trim(),question:query});
      if(session.current!==id){await invoke('stop_live');return;}
      setQuestion('');
    }catch(e){if(session.current===id){setError(String(e));await stop();}}
  };
  return <>
    <button type="button" disabled={disabled||inactive} className={button} onClick={()=>setOpen(true)}>{t('Live screen')}</button>
    {open&&<section className={mobile?'my-2 space-y-2 rounded border p-3 text-sm':'absolute inset-0 z-50 flex flex-col gap-2 overflow-y-auto rounded-lg bg-neutral-950/95 p-3 text-xs text-white'}>
      <header className="flex items-center justify-between gap-2">
        <strong>{active?<span role="status" className="text-red-400">● Gemini Live · {frames?t('{count} frames sent',{count:frames}):t('Connecting…')}</span>:'Gemini Live'}</strong>
        <button type="button" className={button} onClick={()=>{void stop();setOpen(false);}}>{active?t('Stop sharing'):t('Close')}</button>
      </header>
      {!active&&<>
        <p>{t('Google receives screen video at up to 1 fps and your questions. API charges may apply. The key lasts one session.')}</p>
        {!mobile&&<p>{t('Uses the selected screen or the primary screen when all are selected.')}</p>}
        <div className="grid grid-cols-2 gap-2">
          <input ref={secret} className={field} type="password" autoComplete="off" placeholder="Gemini API key" aria-label="Gemini API key"/>
          <input className={field} value={model} aria-label="Gemini Live model" onChange={e=>setModel(e.target.value)}/>
        </div>
      </>}
      {error&&<p role="alert" className="text-red-400">{error}</p>}
      <div className="flex gap-2">
        <input className={field+' flex-1'} disabled={disabled} placeholder={t('Ask about the screen')} value={question} onChange={e=>setQuestion(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void submit();}}}/>
        <button type="button" className={button} disabled={disabled||!question.trim()||(active&&!frames)} onClick={()=>void submit()}>{active?t('Send'):t('Start sharing')}</button>
      </div>
      <div className="overflow-y-auto whitespace-pre-wrap break-words text-sm" aria-live="polite">{reply}</div>
    </section>}
  </>;
}

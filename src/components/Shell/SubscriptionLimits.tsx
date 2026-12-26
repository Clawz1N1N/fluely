import {memo, useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {useI18n} from '@/lib/i18n';
import {listenChatPreferences} from '@/lib/overlay/chat-preferences';
import type {ServiceSnapshot} from '@/lib/overlay/contracts';

type Provider = 'google' | 'chatgpt';
interface Limit {group:string; window:string; remaining:string; reset:string|null}

function period(window:string,language:string) {
  const minutes = window==='weekly'?10080:window==='daily'?1440:Number(window);
  if (!Number.isInteger(minutes)||minutes<=0) return window;
  const [unit,size] = minutes%10080===0?['week',10080] as const:
    minutes%1440===0?['day',1440] as const:minutes%60===0?['hour',60] as const:['minute',1] as const;
  return new Intl.NumberFormat(language,{style:'unit',unit,unitDisplay:'narrow'}).format(minutes/size);
}

export function SubscriptionLimits({snapshot,fallback}:{snapshot:ServiceSnapshot;fallback:string}) {
  const {t}=useI18n();
  const [provider,setProvider]=useState<Provider>();
  const [result,setResult]=useState<{provider:Provider;limits:Limit[]}>();
  const lastProbe=useRef<{provider:Provider;at:number}|undefined>(undefined);
  const waiting=provider==='chatgpt'&&snapshot.busy;
  useEffect(()=>{
    let disposed=false,off:(()=>void)|undefined;
    void listenChatPreferences(prefs=>{
      if(!disposed)setProvider(prefs.use_chatgpt_subscription?'chatgpt':prefs.use_google_subscription?'google':undefined);
    }).then(stop=>disposed?stop():off=stop).catch(()=>{});
    return ()=>{disposed=true;off?.();};
  },[]);
  useEffect(()=>{
    if(!provider||!snapshot.answerVisible||waiting)return;
    let disposed=false,timer:number|undefined;
    const refresh=async()=>{
      lastProbe.current={provider,at:Date.now()};
      const limits=await invoke<Limit[]>('subscription_limits',{provider}).catch(()=>[]);
      if(disposed)return;
      setResult({provider,limits});
      timer=window.setTimeout(refresh,60_000);
    };
    const last=lastProbe.current;
    const delay=provider==='chatgpt'&&last?.provider===provider?Math.max(0,last.at+12_000-Date.now()):0;
    if(delay)timer=window.setTimeout(refresh,delay);
    else void refresh();
    return ()=>{disposed=true;window.clearTimeout(timer);};
  },[provider,snapshot.answerVisible,waiting]);

  if(!provider)return <span title={fallback}>{fallback}</span>;
  if(result?.provider!==provider)return t('Loading…');
  if(!result.limits.length)return t('Quota unavailable');
  return <QuotaRows limits={result.limits}/>;
}

// Capture level and streamed text updates should not reformat dates on every frame.
const QuotaRows=memo(function QuotaRows({limits}:{limits:Limit[]}) {
  const {language,t}=useI18n();
  const groups=new Set(limits.map(limit=>limit.group));
  const rows=limits.map(limit=>{
    const when=limit.reset?new Date(/^\d+$/.test(limit.reset)?Number(limit.reset)*1000:limit.reset):null;
    const value=[period(limit.window,language),limit.remaining].filter(Boolean).join(' ');
    const reset=when&&Number.isFinite(when.valueOf())?t('Resets at {time}',{
      time:when.toLocaleString(language,{dateStyle:'short',timeStyle:'short'}),
    }):'';
    return {short:groups.size>1?limit.group+' '+value:value,detail:[limit.group,value,reset].filter(Boolean).join(' · ')};
  });
  return <span title={rows.map(row=>row.detail).join('\n')} className="text-teal-200">
    {t('Remaining')} {rows.map(row=>row.short).join(' · ')}
  </span>;
});

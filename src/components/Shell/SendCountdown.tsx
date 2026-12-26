import {Timer} from 'lucide-react';
import {useEffect, useState} from 'react';
import type {ServiceSnapshot} from '@/lib/overlay/contracts';
import {t} from '@/lib/i18n';

export function SendCountdown({snapshot:{nextSendAt,sendingBatch}}:{
  snapshot:Pick<ServiceSnapshot,'nextSendAt'|'sendingBatch'>
}){
  const [,tick]=useState(0);
  useEffect(()=>{
    if(!nextSendAt)return;
    let timer:number;
    const update=()=>{
      const ms=nextSendAt-Date.now();
      if(ms>0)timer=window.setTimeout(()=>{tick(n=>n+1);update();},(ms%1000||1000)+5);
    };
    update();
    return ()=>window.clearTimeout(timer);
  },[nextSendAt]);
  if(!nextSendAt&&!sendingBatch)return null;
  const seconds=Math.max(0,Math.ceil(((nextSendAt??0)-Date.now())/1000));
  return <span role="timer" className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-semibold tabular-nums text-teal-200">
    <Timer size={14}/>{sendingBatch||!seconds?t('Preparing batch…'):t('Next send in {seconds} s',{seconds})}
  </span>;
}

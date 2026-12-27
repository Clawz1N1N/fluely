import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {t} from '@/lib/i18n';
import type {SessionMedia} from '@/lib/overlay/session-store';

export function AnswerImage({sessionId,mediaRef}:{sessionId:string;mediaRef:string}){
  const ref=useRef<HTMLDivElement>(null);
  const [src,setSrc]=useState<string>();
  useEffect(()=>{
    let active=true;
    const observer=new IntersectionObserver(([entry])=>{
      if(!entry.isIntersecting)return;
      observer.disconnect();
      void invoke<SessionMedia>('read_chat_media',{sessionId,mediaRef})
        .then(media=>{if(active)setSrc(media.mime==='image/png'?'data:image/png;base64,'+media.base64:'');})
        .catch(()=>{if(active)setSrc('');});
    },{rootMargin:'150px'});
    observer.observe(ref.current!);
    return ()=>{active=false;observer.disconnect();};
  },[sessionId,mediaRef]);
  return <div ref={ref} className="my-2 min-h-8">{src?<img src={src} alt={t('Answer image')} className="max-w-full rounded-lg"/>:
    src===''?<span role="alert">{t('Could not render the answer image.')}</span>:null}</div>;
}

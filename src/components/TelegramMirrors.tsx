import {memo,useCallback,useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen,type UnlistenFn} from '@tauri-apps/api/event';
import {Bot,Bookmark,Check,X} from 'lucide-react';
import {t,useI18n} from '@/lib/i18n';
import {telegramError,telegramSetupError} from '@/lib/telegram';

export type Target='bot'|'saved';
export interface MirrorStatus {
  bot:string|null;
  saved:string|null;
  bot_enabled:boolean;
  saved_enabled:boolean;
}
const title=(target:Target)=>t(target==='bot'?'Telegram bot':'Saved Messages');

export function useTelegramMirrors(){
  const [status,setStatus]=useState<MirrorStatus>();
  const [error,setError]=useState('');
  const [changing,setChanging]=useState(false);
  const revision=useRef(0);
  const refresh=useCallback(async()=>{
    const id=++revision.current;
    try{
      const value=await invoke<MirrorStatus>('telegram_mirror_status');
      if(id===revision.current)setStatus(value);
    }catch(cause){
      if(id===revision.current){setStatus(undefined);setError(telegramSetupError(cause));}
    }
  },[]);
  useEffect(()=>{
    let active=true;
    const stops:UnlistenFn[]=[];
    const register=(off:UnlistenFn)=>{if(active)stops.push(off);else off();};
    const failed=()=>{if(active)setError(t('Could not load Telegram settings.'));};
    void listen('telegram-link-changed',()=>void refresh())
      .then(off=>{register(off);if(active)void refresh();}).catch(failed);
    void listen<{target:Target;code:string}>('telegram-mirror-error',({payload})=>{
      if(active)setError(title(payload.target)+' · '+telegramError(payload.code));
    }).then(register).catch(failed);
    return()=>{active=false;revision.current++;stops.forEach(stop=>stop());};
  },[refresh]);

  const toggle=async(target:Target)=>{
    if(!status?.[target]||changing)return;
    const enabled=!status[`${target}_enabled`];
    setChanging(true);setError('');
    try{
      const result=await invoke<MirrorStatus>('telegram_set_mirror',{target,enabled,expected:status[target]});
      revision.current++;
      setStatus(result);
    }catch(cause){setError(telegramSetupError(cause));await refresh();}
    finally{setChanging(false);}
  };
  return {status,refresh,changing,toggle,error,clearError:()=>setError('')};
}

export function MirrorSwitch({target,mirrors,disabled,compact=false,mobile=false}:{
  target:Target;mirrors:ReturnType<typeof useTelegramMirrors>;disabled?:boolean;compact?:boolean;mobile?:boolean;
}){
  const {t}=useI18n();
  const destination=mirrors.status?.[target];
  const active=!!destination&&!!mirrors.status?.[`${target}_enabled`];
  const label=t(target==='bot'?'Mirror to Telegram bot':'Mirror to Saved Messages');
  const hint=destination?label+' · '+destination+' · '+t('New messages and replies only'):t('Connect in Telegram settings first.');
  const Icon=target==='bot'?Bot:Bookmark;
  return <button type="button" role="switch" aria-checked={active} aria-label={label} title={hint}
    disabled={disabled||!destination||mirrors.changing}
    data-telegram-target={target} onClick={()=>void mirrors.toggle(target)}
    className={compact?'chat-icon':'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-45 '+(active?'bg-primary text-primary-foreground':'bg-background hover:bg-accent')}>
    <Icon size={compact?16:17} aria-hidden="true"/>
    {!compact&&<>{mobile?title(target):label}{active&&<Check size={15} aria-hidden="true"/>}</>}
  </button>;
}

export function MirrorError({mirrors}:{mirrors:ReturnType<typeof useTelegramMirrors>}){
  const {t}=useI18n();
  if(!mirrors.error)return null;
  return <div role="alert" className="flex w-full items-center justify-between gap-2 rounded-lg border border-rose-500/50 bg-rose-500/10 px-2 py-1 text-xs">
    {mirrors.error}
    <button type="button" className="p-1" aria-label={t('Close')} onClick={mirrors.clearError}><X size={14}/></button>
  </div>;
}

export const TelegramMirrors=memo(function TelegramMirrors({disabled,mobile=false}:{disabled?:boolean;mobile?:boolean}){
  const mirrors=useTelegramMirrors();
  return <>
    <MirrorError mirrors={mirrors}/>
    {(['bot','saved'] as const).map(target=><MirrorSwitch key={target} target={target} mirrors={mirrors}
      compact={!mobile} mobile={mobile} disabled={disabled}/>)}
  </>;
});

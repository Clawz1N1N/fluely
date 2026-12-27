import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {openUrl} from '@tauri-apps/plugin-opener';
import {Copy,ExternalLink,Send,X} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {telegramError,telegramLink} from '@/lib/telegram';

export function TelegramPreview({message,close}:{message:string;close:()=>void}){
  const {t}=useI18n();
  const panel=useRef<HTMLDialogElement>(null);
  const [chat,setChat]=useState<string|null>(),[text,setText]=useState(message);
  const [busy,setBusy]=useState(false),[sent,setSent]=useState(false);
  const [status,setStatus]=useState(''),[error,setError]=useState('');
  useEffect(()=>{
    const dialog=panel.current!;
    dialog.showModal();
    let active=true;
    void invoke<string|null>('telegram_destination').then(value=>{if(active)setChat(value);})
      .catch(()=>{if(active)setError(telegramError('store'));});
    return()=>{active=false;dialog.close();};
  },[]);
  const doAction=async(action:'bot'|'share'|'copy')=>{
    if(busy||!text.trim())return;
    setBusy(true);setStatus('');setError('');
    try{
      if(action==='bot'&&chat&&!sent){
        const count=await invoke<number>('telegram_send',{chat,text});
        setStatus(t('Telegram messages sent: {count}.',{count}));setSent(true);
      }else if(action==='share'&&link){
        await openUrl(link);
      }else if(action==='copy'){
        await navigator.clipboard.writeText(text);
        setStatus(t('Copied to clipboard!'));
      }
    }catch(error){
      setError(action==='bot'?telegramError(error):t(action==='share'?'Unable to open Telegram.':'Failed to copy to clipboard.'));
    }finally{setBusy(false);}
  };
  const link=telegramLink(text);
  const button='inline-flex items-center gap-1.5 rounded-lg border border-white/20 px-3 py-2 hover:bg-white/10 disabled:opacity-40';
  return <dialog ref={panel} className="m-auto w-[min(94vw,30rem)] space-y-2 rounded-xl border border-white/20 bg-neutral-900 p-3 text-xs text-white backdrop:bg-black/60"
    aria-label="Telegram" onCancel={event=>{event.preventDefault();close();}} onKeyDown={event=>event.stopPropagation()}>
    <div className="flex items-center justify-between"><strong>Telegram</strong>
      <button className="chat-icon" type="button" aria-label={t('Close')} onClick={close}><X size={15}/></button>
    </div>
    <textarea className="h-[min(30vh,10rem)] w-full rounded-lg border border-white/20 bg-white/5 p-2" aria-label={t('Message preview')}
      value={text} disabled={busy} onChange={e=>{setText(e.target.value);setStatus('');setError('');setSent(false);}}/>
    <p className="text-white/70">{link?t('Choose Saved Messages or a chat in Telegram. The text goes into the share URL and may appear in browser history.'):t('Copy this text into Saved Messages or use your bot.')}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={!link||busy} onClick={()=>void doAction('share')}><ExternalLink size={14}/>{t('Open Telegram')}</button>
      <button type="button" className={button} disabled={!text.trim()||busy} onClick={()=>void doAction('copy')}><Copy size={14}/>{t('Copy text')}</button>
    </div>
    {chat&&<button type="button" className={button+' bg-teal-700'} disabled={!text.trim()||busy||sent||text.length>65536}
      onClick={()=>void doAction('bot')}><Send size={14}/>{t('Send via bot to {chat}',{chat})}</button>}
    {chat===null&&<p className="text-white/70">{t('Set up a bot in Settings → Application → Telegram.')}</p>}
    {chat&&text.length>4096&&<p>{t(text.length>65536?'Shorten this message before sending.':'The bot will send this text in several messages.')}</p>}
    {busy&&<p role="status">{t('Loading…')}</p>}
    {status&&<p role="status" className="text-teal-200">{status}</p>}
    {error&&<p role="alert" className="text-red-300">{error}</p>}
  </dialog>;
}

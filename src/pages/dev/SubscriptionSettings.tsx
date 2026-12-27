import {ProviderIcon} from './ProviderIcon';
import {useEffect, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {useI18n} from '@/lib/i18n';
import {listenChatPreferences, updateChatPreferences} from '@/lib/overlay/chat-preferences';

export function SubscriptionSettings(){
  const {t}=useI18n();
  const [active,setActive]=useState<'chatgpt'|'google'|null>(null);
  const [signedIn,setSignedIn]=useState<boolean>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    let disposed=false;
    let unlisten:(()=>void)|undefined;
    void listenChatPreferences(prefs=>{if(!disposed)setActive(prefs.use_chatgpt_subscription?'chatgpt':prefs.use_google_subscription?'google':null);})
      .then(stop=>{if(disposed)stop();else unlisten=stop;}).catch(cause=>{if(!disposed)setError(String(cause));});
    void invoke<boolean>('chatgpt_subscription_status').then(value=>{if(!disposed)setSignedIn(value);})
      .catch(()=>{if(!disposed)setSignedIn(false);});
    return ()=>{disposed=true;unlisten?.();};
  },[]);
  const select=async(provider:'chatgpt'|'google')=>{
    setBusy(true);setError('');
    try{
      if(active===provider){await updateChatPreferences({use_chatgpt_subscription:false,use_google_subscription:false});return;}
      const connected=provider==='chatgpt'?signedIn||await invoke<boolean>('sign_in_chatgpt_subscription'):
        (await invoke<unknown[]>('subscription_models',{provider})).length>0;
      if(provider==='chatgpt')setSignedIn(connected);
      if(!connected)throw new Error(provider==='chatgpt'?'Sign in with ChatGPT in AI settings first.':'Sign in to Antigravity with your Google account and verify agy usage first.');
      await updateChatPreferences({use_chatgpt_subscription:provider==='chatgpt',use_google_subscription:provider==='google'});
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}
    finally{setBusy(false);}
  };
  return <section className="rounded-xl border bg-card p-4" aria-label={t('Subscription access')}>
    <h2 className="text-sm font-semibold">{t('Subscription access')}</h2>
    <p className="mt-1 text-sm text-muted-foreground">{t('Use your account quota through the official Codex or Antigravity CLI. Claude subscription sign-in is unavailable in Fluely.')}</p>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button type="button" disabled={busy} aria-pressed={active==='chatgpt'} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-muted disabled:opacity-40" onClick={()=>void select('chatgpt')}>
        <ProviderIcon preset="openai-compatible"/>{t(active==='chatgpt'?'Use configured providers':signedIn?'Use ChatGPT subscription':'Sign in with ChatGPT')}
      </button>
      <button type="button" disabled={busy} aria-pressed={active==='google'} className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm font-medium transition-colors hover:bg-accent aria-pressed:border-primary aria-pressed:bg-muted disabled:opacity-40" onClick={()=>void select('google')}>
        <ProviderIcon preset="google-account"/>{t(active==='google'?'Use configured providers':'Use Google subscription')}
      </button>
      {active&&<span className="text-xs font-medium">{t(active==='chatgpt'?'ChatGPT subscription active':'Google subscription active')}</span>}
    </div>
    {error&&<p role="alert" className="mt-1 text-xs text-destructive">{t(error)}</p>}
  </section>;
}

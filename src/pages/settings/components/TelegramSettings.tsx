import {useEffect,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {Send} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {telegramError} from '@/lib/telegram';
import {fieldStyle,primaryButton,secondaryButton,SettingsSection} from './SettingsSection';

export function TelegramSettings(){
  const {t}=useI18n();
  const [saved,setSaved]=useState(''),[chat,setChat]=useState(''),[token,setToken]=useState('');
  const [busy,setBusy]=useState(true),[error,setError]=useState(''),[status,setStatus]=useState('');
  useEffect(()=>{
    let active=true;
    void invoke<string|null>('telegram_destination').then(value=>{
      if(active&&value){setChat(value);setSaved(value);}
    }).catch(()=>{if(active)setError(telegramError('store'));}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[]);
  const save=async(remove=false)=>{
    const destination=remove?'':chat.trim();
    setBusy(true);setStatus('');setError('');
    try{
      await invoke('telegram_configure',{chat:destination||null,token:remove?null:token.trim()||null});
      setChat(destination);setSaved(destination);setToken('');
      setStatus(t(remove?'Telegram bot removed.':'Telegram settings saved.'));
    }catch(error){setError(telegramError(error));}
    finally{setBusy(false);}
  };
  return <SettingsSection title="Telegram" icon={Send}
    description={t('Choose a message in chat to share it to Saved Messages or send it via your bot. Only the selected text is shared.')}>
    <p className="text-sm text-muted-foreground">{t('Optional bot setup: create a bot with /newbot in @BotFather, then send /start to your bot. Enter a numeric chat ID or a public @channel where your bot can post.')}</p>
    <form className="space-y-3" onSubmit={event=>{event.preventDefault();if(!busy&&chat.trim()&&(saved||token.trim()))void save();}}>
      <div className="grid gap-3 @lg:grid-cols-2">
        <label className="grid gap-1 text-sm">{t('Bot token')}
          <input type="password" className={fieldStyle} value={token} disabled={busy} autoComplete="new-password"
            required={!saved} placeholder={saved?t('Leave blank to keep the saved token'):'123456789:…'} onChange={e=>setToken(e.target.value)}/>
        </label>
        <label className="grid gap-1 text-sm">{t('Telegram chat ID')}
          <input className={fieldStyle} value={chat} disabled={busy} autoComplete="off" required
            placeholder="123456789 / -100… / @channel" onChange={e=>setChat(e.target.value)}/>
        </label>
      </div>
      <p className="text-xs text-muted-foreground">{t('The token stays in the system credential store. Saving settings sends nothing.')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button className={primaryButton} disabled={busy||!chat.trim()||(!saved&&!token.trim())}>{t('Save')}</button>
        {saved&&<button type="button" disabled={busy} className={secondaryButton} onClick={()=>void save(true)}>{t('Remove')}</button>}
        {status&&<span role="status" className="text-sm">{status}</span>}
        {error&&<span role="alert" className="text-sm text-destructive">{error}</span>}
      </div>
    </form>
  </SettingsSection>;
}

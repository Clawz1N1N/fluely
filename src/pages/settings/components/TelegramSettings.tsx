import {useEffect,useState,type ReactNode} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {openUrl} from '@tauri-apps/plugin-opener';
import {Bot,Bookmark,ExternalLink,Send} from 'lucide-react';
import {useI18n} from '@/lib/i18n';
import {telegramSetupError} from '@/lib/telegram';
import {listenChatPreferences,updateChatPreferences} from '@/lib/overlay/chat-preferences';
import {MirrorError,MirrorSwitch,useTelegramMirrors,type Target} from '@/components/TelegramMirrors';
import {fieldStyle,primaryButton,secondaryButton,SettingsSection} from './SettingsSection';

type Mirrors=ReturnType<typeof useTelegramMirrors>;
type Pair={url:string;username:string};
const labelStyle='grid min-w-0 gap-1 text-sm';
const groupStyle='flex flex-wrap items-center gap-2';
const hint='text-sm leading-relaxed text-muted-foreground';
const open=async(url:string)=>{
  try{await openUrl(url);}catch{throw 'open';}
};

function useOperation(){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const run=async(task:()=>Promise<void>)=>{
    if(busy)return;
    setBusy(true);setError('');
    try{await task();}
    catch(cause){setError(telegramSetupError(cause));}
    finally{setBusy(false);}
  };
  return {busy,error,run,reset:()=>setError('')};
}

function Connection({target,mirrors,operation,children}:{
  target:Target;mirrors:Mirrors;operation:ReturnType<typeof useOperation>;children:ReactNode;
}){
  const {t}=useI18n();
  const Icon=target==='bot'?Bot:Bookmark;
  const destination=mirrors.status?.[target];
  return <div className="min-w-0 space-y-3 rounded-xl border bg-muted/20 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex flex-wrap items-center gap-2 font-medium">
        <Icon size={17} aria-hidden="true"/>{t(target==='bot'?'Telegram bot':'Saved Messages')}
        {destination&&<span className="break-all rounded-md bg-primary/10 px-2 py-1 text-xs text-primary">{destination}</span>}
      </h3>
      <MirrorSwitch target={target} mirrors={mirrors} disabled={operation.busy}/>
    </div>
    {children}
    {operation.busy&&<p className="text-sm" role="status">{t('Loading…')}</p>}
    {operation.error&&<p className="text-sm text-destructive" role="alert">{operation.error}</p>}
  </div>;
}

function BotConnection({mirrors}:{mirrors:Mirrors}){
  const {t}=useI18n();
  const [token,setToken]=useState(''),[chat,setChat]=useState('');
  const [manual,setManual]=useState(false),[pair,setPair]=useState<Pair>();
  const operation=useOperation();
  const [legacy,setLegacy]=useState<string|null>(null);
  const linked=mirrors.status?.bot||legacy;
  useEffect(()=>{
    let active=true;
    setLegacy(null);
    if(mirrors.status&&!mirrors.status.bot)void invoke<string|null>('telegram_destination')
      .then(chat=>{if(active)setLegacy(chat);}).catch(()=>{});
    return()=>{active=false;};
  },[mirrors.status]);
  const busy=operation.busy||mirrors.changing||!mirrors.status;
  const submit=async()=>{
    if(pair){
      await invoke<string>('telegram_pair_check');
    }else if(manual){
      if(!chat.trim())throw 'chat';
      await invoke('telegram_configure',{chat:chat.trim(),token:token.trim()||null});
    }else{
      const next=await invoke<Pair>('telegram_pair_start',{token:token.trim()});
      if(!next.url.startsWith('https://t.me/'))throw 'open';
      setToken('');setPair(next);
      await open(next.url);return;
    }
    setPair(undefined);setToken('');setChat('');setManual(false);
    await mirrors.refresh();
  };
  const remove=async()=>{
    await invoke('telegram_configure',{chat:null,token:null});
    setPair(undefined);setToken('');setChat('');setManual(false);
    await mirrors.refresh();
  };
  const flip=()=>{
    setPair(undefined);operation.reset();
    if(!pair){setChat(linked??'');setManual(!manual);}
  };
  return <Connection target="bot" mirrors={mirrors} operation={operation}>
    <form autoComplete="off" onSubmit={e=>{e.preventDefault();if(!busy)void operation.run(submit);}}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        {legacy&&<p className={hint}>{t('Verify the saved chat {chat} before enabling automatic delivery. Choose Enter chat ID and save again.',{chat:legacy})}</p>}
        {pair?<p className={hint}>{t('Press Start in {bot}, then check the link here within five minutes.',{bot:'@'+pair.username.replace(/^@/,'')})}</p>:<>
          <p className={hint}>{t('Create a bot with /newbot in @BotFather. Paste the token and open the bot on your device.')}</p>
          <div className={manual?'grid gap-3 @lg:grid-cols-2':''}>
            <label className={labelStyle}>{t('Bot token')}
              <input type="password" className={fieldStyle} value={token} autoComplete="new-password"
                required={!manual||!linked} placeholder={manual&&linked?t('Leave blank to keep the saved token'):'123456789:…'} onChange={e=>setToken(e.target.value)}/>
            </label>
            {manual&&<label className={labelStyle}>{t('Telegram chat ID')}
              <input className={fieldStyle} value={chat} autoComplete="off" required
                placeholder="123456789 / -100… / @channel" onChange={e=>setChat(e.target.value)}/>
            </label>}
          </div>
          {manual&&<p className={hint}>{t('Use a numeric chat ID or a public @channel where the bot can post.')}</p>}
        </>}
        <div className={groupStyle}>
          <button type="submit" className={primaryButton} disabled={busy||(!pair&&(manual?!chat.trim()||(!linked&&!token.trim()):!token.trim()))}>
            {t(pair?'Check link':manual?'Save':'Link bot')}
          </button>
          {pair&&<button type="button" className={secondaryButton} onClick={()=>void operation.run(()=>open(pair.url))}>{t('Open Telegram')}</button>}
          <button type="button" className={secondaryButton} onClick={flip}>{t(pair||manual?'Cancel':'Enter chat ID')}</button>
          {linked&&!pair&&<button type="button" className={secondaryButton} onClick={()=>void operation.run(remove)}>{t('Unlink bot')}</button>}
        </div>
      </fieldset>
    </form>
  </Connection>;
}

function SavedConnection({mirrors}:{mirrors:Mirrors}){
  const {t}=useI18n();
  const [step,setStep]=useState<'phone'|'code'|'password'>('phone');
  const [apiId,setApiId]=useState(''),[hash,setHash]=useState(''),[phone,setPhone]=useState('');
  const [secret,setSecret]=useState('');
  const operation=useOperation();
  const linked=mirrors.status?.saved;
  const busy=operation.busy||mirrors.changing||!mirrors.status;
  const clear=()=>{setApiId('');setHash('');setPhone('');setSecret('');};
  const login=async()=>{
    if(step==='phone'){
      const id=Number(apiId);
      if(!Number.isInteger(id)||id<1||id>2147483647||!/^[a-f0-9]{32}$/i.test(hash.trim()))throw 'api';
      await invoke('telegram_saved_login',{apiId:id,apiHash:hash.trim(),phone:phone.replace(/[ ()-]/g,'')});
      clear();setStep('code');return;
    }
    const result=step==='code'
      ?await invoke<'password'|'ready'>('telegram_saved_code',{code:secret.trim()})
      :await invoke<'ready'>('telegram_saved_password',{password:secret});
    clear();
    if(result==='password'){setStep('password');return;}
    setStep('phone');await mirrors.refresh();
  };
  const logout=async()=>{
    try{await invoke('telegram_saved_logout');}
    finally{clear();setStep('phone');await mirrors.refresh();}
  };
  return <Connection target="saved" mirrors={mirrors} operation={operation}>
    {linked?<button type="button" className={secondaryButton} disabled={busy} onClick={()=>void operation.run(logout)}>{t('Sign out of Telegram')}</button>:
      <form autoComplete="off" onSubmit={e=>{e.preventDefault();if(!busy)void operation.run(login);}}>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {step==='phone'?<>
            <p className={hint}>{t('Sign in with your Telegram account. Get your own API ID and API hash under API development tools on my.telegram.org.')}</p>
            <button type="button" className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
              onClick={()=>void operation.run(()=>open('https://my.telegram.org/apps'))}>
              my.telegram.org <ExternalLink size={14}/>
            </button>
            <div className="grid gap-3 @lg:grid-cols-2">
              <label className={labelStyle}>API ID
                <input className={fieldStyle} value={apiId} onChange={e=>setApiId(e.target.value)}
                  inputMode="numeric" pattern="[1-9][0-9]{0,9}" autoComplete="off" required/>
              </label>
              <label className={labelStyle}>API hash
                <input className={fieldStyle} type="password" value={hash} onChange={e=>setHash(e.target.value)}
                  autoComplete="new-password" required/>
              </label>
            </div>
            <label className={labelStyle}>{t('Phone number with country code')}
              <input className={fieldStyle} type="tel" value={phone} onChange={e=>setPhone(e.target.value)}
                autoComplete="tel" required placeholder="+380 …"/>
            </label>
          </>:<label className={labelStyle}>{t(step==='code'?'Telegram sign-in code':'Two-step verification password')}
            <input key={step} className={fieldStyle} type="password" inputMode={step==='code'?'numeric':'text'}
              autoComplete={step==='code'?'one-time-code':'off'} value={secret} onChange={e=>setSecret(e.target.value)} required/>
          </label>}
          <div className={groupStyle}>
            <button type="submit" disabled={busy} className={primaryButton}>{t(step==='phone'?'Request code':'Sign in to Telegram')}</button>
            {step!=='phone'&&<button type="button" className={secondaryButton} onClick={()=>void operation.run(logout)}>{t('Cancel')}</button>}
          </div>
        </fieldset>
      </form>}
  </Connection>;
}

export function TelegramSettings(){
  const {t}=useI18n();
  const mirrors=useTelegramMirrors();
  const [png,setPng]=useState<boolean>();
  const change=useOperation();
  useEffect(()=>{
    const off=listenChatPreferences(p=>setPng(p.telegram_answer_png!==false));
    void off.catch(()=>setPng(undefined));
    return ()=>{void off.then(stop=>stop()).catch(()=>{});};
  },[]);
  return <SettingsSection title="Telegram" icon={Send}
    description={t('Each switch copies new messages and AI replies, including on-screen answers, directly from this device to Telegram. Both start off when Fluely opens.')}>
    <MirrorError mirrors={mirrors}/>
    <label className="flex items-center gap-2 text-sm font-medium">
      <input type="checkbox" disabled={png===undefined||change.busy} checked={png??false}
        onChange={e=>{const value=e.target.checked;void change.run(async()=>{await updateChatPreferences({telegram_answer_png:value});});}}/>
      {t('Also send each reply as an image')}
    </label>
    <p className={hint}>{t('Diagrams, formulas and model images are included even when this is off. Input screenshots and files are excluded.')}</p>
    {change.error&&<p role="alert" className="text-sm text-destructive">{change.error}</p>}
    <BotConnection mirrors={mirrors}/>
    <SavedConnection mirrors={mirrors}/>
  </SettingsSection>;
}

import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {listen,type UnlistenFn} from '@tauri-apps/api/event';
import { t, useI18n } from '@/lib/i18n';
import { getAllSystemPrompts } from '@/lib/database';
import { LANGUAGES } from '@/lib/response-settings.constants';
import { listenChatPreferences, updateChatPreferences } from '@/lib/overlay/chat-preferences';
import { modelDisplayName, type ChatPreferences, type ModelSource } from '@/lib/overlay/chat-preferences-core';
import type { ProviderEntry, ProviderKind } from '@/lib/overlay/provider-types';
import type { SystemPrompt } from '@/types';
import type { LocalEngineConfig } from '@/lib/overlay/local-engine-client';
import {providerConfigurationKey} from '@/lib/overlay/neural-availability';

import { Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Cpu, KeyRound, SlidersHorizontal, X } from 'lucide-react';
import { accountChoices, accountForModel, activeModel, preferredModel, type Account } from './chat-selector';

const titles = {
  provider:'Provider & API account', model:'Model', effort:'Reasoning effort', settings:'Chat settings',
  prompt:'Prompt', language:'Response Language', length:'Response Length',
  stt:'Speech recognition', tts:'Speech playback', vision:'Vision',
};
type Panel = keyof typeof titles;
type Subscription = 'chatgpt'|'google';
interface SubscriptionModel {id:string; name:string; efforts:string[]; supports_images:boolean; supports_audio:boolean; is_default:boolean}
const subscriptionNames = {chatgpt:'ChatGPT · Codex', google:'Google · Antigravity'};
const lengths:Record<string,string> = {auto:'Auto',short:'Short',medium:'Balanced',detailed:'Detailed'};

export function ChatQuickControls({interactive}:{interactive:boolean}) {
  useI18n();
  const root=useRef<HTMLDivElement>(null);
  const [subscriptions,setSubscriptions]=useState<Partial<Record<Subscription,SubscriptionModel[]>>>({});
  const [loadingModels,setLoadingModels]=useState(false);
  const [preferences,setPreferences]=useState<ChatPreferences>();
  const [providers,setProviders]=useState<ProviderEntry[]>([]);
  const providerKey=useRef('');
  const [localConfigs,setLocalConfigs]=useState<LocalEngineConfig[]>([]);
  const [piperAvailable,setPiperAvailable]=useState(false);
  const [nativeTts,setNativeTts]=useState({backend:'system',voice:''});
  const [prompts,setPrompts]=useState<SystemPrompt[]>([]);
  const [panel,setPanel]=useState<Panel|null>(null);
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [customEffort,setCustomEffort]=useState('');
  const refresh=async()=>{const results=await Promise.allSettled([invoke<ProviderEntry[]>('list_providers'),invoke<LocalEngineConfig[]>('get_local_engine_configs'),invoke<{voice:string;backend:string}>('get_tts_settings')]);
    if(results[0].status==='fulfilled'){providerKey.current=providerConfigurationKey(results[0].value);setProviders(results[0].value);}else throw results[0].reason;
    if(results[1].status==='fulfilled')setLocalConfigs(results[1].value);
    if(results[2].status==='fulfilled'){setNativeTts(results[2].value);setPiperAvailable(results[2].value.voice.toLowerCase().endsWith('.onnx'));}
  };
  useEffect(()=>{let disposed=false,off:(()=>void)|undefined;
    void listenChatPreferences(value=>{if(!disposed)setPreferences(value);}).then(stop=>{if(disposed)stop();else off=stop;}).catch(error=>setError(String(error)));
    return()=>{disposed=true;off?.();};},[]);
  useEffect(()=>{if(!interactive)setPanel(null);},[interactive]);
  useEffect(()=>{let disposed=false;const stops:UnlistenFn[]=[];const reload=()=>{if(!disposed)void refresh().catch(()=>{});};reload();
    void listen<{providers:ProviderEntry[]}>('providers-status',event=>{const next=providerConfigurationKey(event.payload.providers);if(next!==providerKey.current){providerKey.current=next;if(!disposed)setProviders(event.payload.providers);}}).then(stop=>{if(disposed)stop();else stops.push(stop);}).catch(()=>{});
    for(const name of ['local-engine-status','neural-settings-changed'])void listen(name,reload).then(stop=>{if(disposed)stop();else stops.push(stop);}).catch(()=>{});
    return()=>{disposed=true;stops.forEach(stop=>stop());};},[]);
  const run=async(operation:()=>Promise<unknown>,close=true)=>{setBusy(true);setError('');try{await operation();if(close)setPanel(null);}catch(error){setError(t(error instanceof Error?error.message:String(error)));}finally{setBusy(false);}};
  const patch=async(value:Parameters<typeof updateChatPreferences>[0])=>setPreferences(await updateChatPreferences(value));
  const subscription=preferences?.use_chatgpt_subscription?'chatgpt':preferences?.use_google_subscription?'google':null;
  useEffect(()=>{
    if(!subscription||subscriptions[subscription]||(panel!=='model'&&panel!=='effort'))return;
    let disposed=false;
    setLoadingModels(true);
    void invoke<SubscriptionModel[]>('subscription_models',{provider:subscription}).then(models=>{
      if(!disposed)setSubscriptions(previous=>({...previous,[subscription]:models}));
    }).catch(reason=>{
      if(!disposed)setError(t(String(reason)));
    }).finally(()=>{if(!disposed)setLoadingModels(false);});
    return()=>{disposed=true;};
  },[subscription,panel,subscriptions]);
  useEffect(()=>{
    if(!panel)return;
    const dismiss=(event:PointerEvent)=>{
      if(!root.current?.contains(event.target as Node))setPanel(null);
    };
    document.addEventListener('pointerdown',dismiss);
    return()=>document.removeEventListener('pointerdown',dismiss);
  },[panel]);
  const open=(next:Panel)=>{
    setPanel(panel===next?null:next);
    setSearch('');setCustomEffort('');setError('');
    if(next==='settings'||next==='prompt')void getAllSystemPrompts().then(setPrompts).catch(reason=>setError(String(reason)));
    if(next!=='language'&&next!=='length'&&next!=='prompt')void refresh().catch(reason=>setError(String(reason)));
  };
  const selectModel=async(kind:ProviderKind,source:ModelSource,provider_id:string|null)=>{
    if(source==='local'&&provider_id?.startsWith('fluely-local-')&&!providers.find(p=>p.id===provider_id)?.enabled)await invoke('start_local_engine',{kind:provider_id.slice('fluely-local-'.length)});
    if(kind==='stt'&&source==='system'&&!provider_id){
      const installed=await invoke<Array<{id:string;name:string}>>('list_system_stt_languages');
      if(!installed.length)throw new Error(t('No offline Windows speech language is installed.'));
      const locale=await invoke<string>('get_system_locale');const selected=installed.find(p=>p.id.toLowerCase()===locale.toLowerCase())??installed.find(p=>p.id.toLowerCase().startsWith(locale.split(/[-_]/)[0].toLowerCase()))??installed[0];
      provider_id=`system-stt:${selected.id}`;
      await invoke('upsert_provider',{provider:{id:provider_id,kind:'stt',preset:'system-stt',base_url:'http://localhost',model:selected.id,model_display_name:selected.name,provider_name:'Windows STT',supports_images:false,rank:0,enabled:true,limit_per_second:0,limit_per_minute:0,limit_per_hour:0,limit_per_day:0,curl:null,streaming:false,response_content_path:'text',variables:{},secret_keys:[]}});
    }
    if(kind==='vision'){
      const settings=await invoke<Record<string,unknown>>('get_vision_settings');
      await invoke('update_vision_settings',{settings:{...settings,vision_provider_id:provider_id,method:'semantic',mode:source==='system'?'ocr+ui':'full'}});
    }
    await patch({selections:{[kind]:{source,provider_id}},...(kind==='brain'?{use_chatgpt_subscription:false,use_google_subscription:false}:{})});
    await refresh();
  };
  const selectSubscription=async(provider:Subscription)=>{
    if(provider===subscription)return;
    const models=await invoke<SubscriptionModel[]>('subscription_models',{provider});
    setSubscriptions(previous=>({...previous,[provider]:models}));
    await patch({use_chatgpt_subscription:provider==='chatgpt',use_google_subscription:provider==='google'});
  };

  const selection=preferences?.selections.brain;
  const accounts=accountChoices(providers,'brain',localConfigs);
  const currentBrain=activeModel(providers,'brain',selection);
  const account=accountForModel(accounts,currentBrain?.id);
  const automatic=!selection?.provider_id;
  const cliModels=subscription?subscriptions[subscription]??[]:[];
  const modelId=(subscription==='chatgpt'?preferences?.codex_model:preferences?.agy_model)??'';
  const cliModel=cliModels.find(item=>modelId?item.id===modelId:item.is_default);
  const providerName=subscription?subscriptionNames[subscription]:
    automatic?[t('Auto'),account?.label].filter(Boolean).join(' · '):account?.label??t('Not configured');
  const modelName=subscription?cliModel?.name||modelId||t('Default'):currentBrain?modelDisplayName(currentBrain):t('Not configured');
  const effort=subscription?(subscription==='chatgpt'?preferences?.codex_effort:preferences?.agy_effort)??'':currentBrain?.reasoning_effort??'off';
  const efforts=subscription?['',...(cliModel?.efforts??[])]:
    currentBrain?.reasoning_efforts?.length?currentBrain.reasoning_efforts:['off','low','medium','high','xhigh','max'];
  const effortName=(value:string)=>!value?t('Default'):value==='off'?t('Off'):value;
  const chooseSubscriptionModel=(model:string)=>patch(subscription==='chatgpt'?
    {codex_model:model,codex_effort:'',codex_images:cliModels.find(item=>item.id===model)?.supports_images??true}:{agy_model:model,agy_effort:''});
  const saveEffort=async(value:string)=>{
    if(subscription)return patch(subscription==='chatgpt'?{codex_effort:value}:{agy_effort:value});
    if(!currentBrain)return;
    await invoke('upsert_provider',{provider:{...currentBrain,reasoning_effort:value,reasoning_efforts:[...new Set([...efforts,value])]}});
    await refresh();
  };

  const matches=(...values:(string|undefined)[])=>values.join(' ').toLowerCase().includes(search.trim().toLowerCase());
  const visibleAccounts=accounts.filter(item=>matches(item.label,item.source));
  const visibleModels=account?.models.filter(model=>matches(model.model,model.model_display_name))??[];
  const audioBadge=(item?:SubscriptionModel)=>item?.supports_audio?t('Audio input'):undefined;
  const visibleCliModels=cliModels.filter(item=>matches(item.name,item.id,audioBadge(item)));
  const chooseAccount=(item:Account)=>selectModel('brain',item.source,preferredModel(item,currentBrain).id);
  const choice=(key:string,label:string,selected:boolean,action:()=>Promise<unknown>,detail?:string)=>
    <button type="button" key={key} disabled={busy} className="chat-choice" aria-pressed={selected} onClick={()=>void run(action)}>
      <span className="min-w-0 break-words">{label}</span>
      {detail&&<span className="ml-auto text-[11px] text-white/55">{detail}</span>}
      {selected&&<Check size={14} className="text-teal-200"/>}
    </button>;
  const searchField=(label:string)=><input autoFocus type="search" className="chat-field mb-1 w-full"
    placeholder={label} aria-label={label} value={search} onChange={event=>setSearch(event.target.value)}/>;
  const empty=<p className="p-2 text-xs text-white/70">{t(search?'No results':'No saved models available. Configure this source in Settings.')}</p>;
  const selectedModel=(kind:ProviderKind)=>{
    const selected=preferences?.selections[kind];
    const source=selected?.source;
    if(kind==='tts'&&(source==='system'||(!source&&nativeTts.backend==='system')))return nativeTts.voice||t('System voice');
    if(kind==='tts'&&source==='local'&&!selected?.provider_id&&piperAvailable)return 'Piper';
    if(kind==='vision'&&source==='system')return 'OCR/UI';
    const model=activeModel(providers,kind,selected);
    return model?modelDisplayName(model):t('Not configured');
  };
  const auxiliaryModels=(kind:'stt'|'tts'|'vision')=>{
    const selected=preferences?.selections[kind];
    const saved=accountChoices(providers,kind,localConfigs);
    const rows=saved.flatMap(item=>item.models.filter(model=>matches(item.label,model.model,model.model_display_name))
      .map(model=>choice(model.id,modelDisplayName(model),selected?.provider_id===model.id,()=>selectModel(kind,item.source,model.id),item.label+' · '+t(item.source==='local'?'Local':item.source==='system'?'System':'Cloud'))));
    return <>
      {searchField(t('Search models'))}
      {!search&&<>
        {choice('auto',t('Auto'),!selected||selected.source==='auto',()=>selectModel(kind,'auto',null))}
        {(kind!=='stt'||!saved.some(item=>item.source==='system'))&&choice('system',kind==='vision'?'OCR/UI':t(kind==='tts'?'System voice':'System dictation'),
          selected?.source==='system',()=>selectModel(kind,'system',null))}
        {kind==='tts'&&piperAvailable&&choice('piper','Piper',selected?.source==='local'&&!selected.provider_id,()=>selectModel(kind,'local',null))}
      </>}
      {rows.length?rows:empty}
    </>;
  };

  const prompt=preferences?.mode_prompts.find(item=>'mode:'+item.modelId===preferences.prompt_id);
  const selectedPrompt=prompts.find(item=>'user:'+item.id===preferences?.prompt_id);
  const language=LANGUAGES.find(item=>item.id===preferences?.response_language);
  const settings={
    prompt:prompt?t(prompt.title):selectedPrompt?.name??t('Default'),
    language:language?t(language.name):t('Auto'),
    length:t(lengths[preferences?.response_length??'auto']),
    stt:selectedModel('stt'),tts:selectedModel('tts'),vision:selectedModel('vision'),
  };
  const inputs=[
    ['provider',providerName,KeyRound],
    ['model',modelName,Cpu],
    ['effort',!subscription&&!currentBrain?'—':effortName(effort),Brain],
  ] as const;
  const disabled=!interactive||busy||!preferences;
  const nested=panel!==null&&panel in settings;
  return <div className="chat-selectors" ref={root} aria-label={t('Selected models')} onKeyDown={event=>{
    if(panel&&event.key==='Escape'){
      event.stopPropagation();
      setPanel(nested?'settings':null);
    }
  }}>
    {inputs.map(([key,value,Icon])=><button type="button" className="chat-selector" key={key}
      disabled={disabled||(key==='effort'&&!currentBrain&&!subscription)}
      title={t(titles[key])+' · '+value} aria-expanded={panel===key} onClick={()=>open(key)}>
      <Icon size={15}/>
      <span className="min-w-0"><span className="block truncate text-[10px] text-white/60">{t(titles[key])}</span>
        <span className="block truncate text-xs font-medium">{value}</span>
      </span>
      <ChevronDown size={13} className="ml-auto"/>
    </button>)}
    <button type="button" className="chat-icon" disabled={disabled} aria-label={t('Chat settings')}
      title={t('Chat settings')} aria-expanded={panel==='settings'||nested} onClick={()=>open('settings')}>
      <SlidersHorizontal size={17}/>
    </button>
    {interactive&&panel&&preferences&&<div className="chat-popover" data-panel={panel} role="region" aria-label={t(titles[panel])}>
      <header className="mb-1 flex items-center gap-1 text-xs font-semibold">
        {nested&&<button type="button" className="chat-icon" onClick={()=>open('settings')} aria-label={t('Назад')}><ChevronLeft size={15}/></button>}
        <span className="mr-auto pl-2">{t(titles[panel])}</span>
        <button type="button" className="chat-icon" onClick={()=>setPanel(null)} aria-label={t('Close')}><X size={14}/></button>
      </header>
      {error&&<p role="alert" className="break-words p-2 text-xs text-rose-200">{error}</p>}
      {panel==='provider'&&<>
        {searchField(t('Search'))}
        {!search&&choice('auto',t('Auto'),!subscription&&automatic,()=>selectModel('brain','auto',null))}
        {(['chatgpt','google'] as const).filter(id=>matches(subscriptionNames[id])).map(id=>
          choice(id,subscriptionNames[id],id===subscription,()=>selectSubscription(id),t('Subscription access')))}
        {visibleAccounts.map(item=>choice(item.id,item.label,!subscription&&!automatic&&item.id===account?.id,
          ()=>chooseAccount(item),item.source==='local'?t('Local'):'API'))}
        {!visibleAccounts.length&&!matches(...Object.values(subscriptionNames))&&empty}
      </>}
      {panel==='model'&&<>
        {searchField(t('Search models'))}
        {subscription?<>{!search&&choice('default',t('Default'),!modelId,()=>chooseSubscriptionModel(''),audioBadge(cliModels.find(item=>item.is_default)))}
          {visibleCliModels.map(item=>choice(item.id,item.name,item.id===modelId,()=>chooseSubscriptionModel(item.id),[audioBadge(item),item.name!==item.id&&item.id].filter(Boolean).join(' · ')))}
          {loadingModels?<p className="p-2 text-xs">{t('Loading…')}</p>:!visibleCliModels.length&&empty}
        </>:account&&visibleModels.length?visibleModels.map(item=>choice(item.id,modelDisplayName(item),currentBrain?.id===item.id,
          ()=>selectModel('brain',account.source,item.id),item.model_display_name!==item.model?item.model:undefined)):empty}
      </>}
      {panel==='effort'&&<>
        <p className="mb-1 px-2 text-[11px] text-white/55">{modelName}</p>
        {subscription&&loadingModels&&<p className="p-2 text-xs">{t('Loading…')}</p>}
        {efforts.map(value=>choice(value,effortName(value),value===effort,()=>saveEffort(value)))}
        {!subscription&&<form className="mt-1 flex gap-1" onSubmit={event=>{
          event.preventDefault();
          if(/^[A-Za-z]+$/.test(customEffort))void run(()=>saveEffort(customEffort));
        }}>
          <input className="chat-field flex-1" aria-label={t('Custom effort (English letters)')}
            placeholder={t('Custom effort (English letters)')} pattern="[A-Za-z]+" value={customEffort}
            onChange={event=>setCustomEffort(event.target.value)}/>
          <button className="rounded-lg bg-white/10 px-2 text-xs disabled:opacity-50" disabled={busy||!/^[A-Za-z]+$/.test(customEffort)}>{t('Save')}</button>
        </form>}
      </>}
      {panel==='settings'&&(Object.keys(settings) as Array<keyof typeof settings>).map(key=>
        <button type="button" className="chat-choice" key={key} onClick={()=>open(key)}>
          {t(titles[key])}<span className="ml-auto max-w-[50%] truncate text-white/65">{settings[key]}</span><ChevronRight size={12}/>
        </button>)}
      {panel==='prompt'&&<>
        <button type="button" className="chat-choice" onClick={()=>setPanel(null)}>{t('Keep current instructions')}</button>
        {preferences.mode_prompts.map(item=>choice('mode:'+item.modelId,t(item.title),preferences.prompt_id==='mode:'+item.modelId,
          ()=>patch({prompt_id:'mode:'+item.modelId,system_prompt:item.prompt})))}
        {prompts.map(item=>choice('user:'+item.id,item.name,preferences.prompt_id==='user:'+item.id,
          ()=>patch({prompt_id:'user:'+item.id,system_prompt:item.prompt})))}
      </>}
      {panel==='language'&&<>
        {choice('auto',t('Auto — question language'),preferences.response_language==='auto',()=>patch({response_language:'auto'}))}
        {LANGUAGES.map(item=>choice(item.id,item.flag+' '+t(item.name),preferences.response_language===item.id,()=>patch({response_language:item.id})))}
      </>}
      {panel==='length'&&Object.entries(lengths).map(([id,label])=>choice(id,t(label),preferences.response_length===id,()=>patch({response_length:id})))}
      {(panel==='stt'||panel==='tts'||panel==='vision')&&auxiliaryModels(panel)}
    </div>}
    {error&&!panel&&<p role="alert" className="col-span-full text-xs text-rose-200">{error}</p>}
  </div>;
}

import type { AudioMode, ChatPreferences } from './chat-preferences-core';
import { subscriptionText } from './subscription-text';
import { t } from '@/lib/i18n';

export interface AudioClip {id:string; channel:'[mic]'|'[system]'; data:string}
export interface AudioRoute {mode:AudioMode; requested:AudioMode; target:string; stt:boolean}
export interface AudioModel {id:string; supports_audio:boolean; is_default:boolean}
export function selectedClient(p?:ChatPreferences){
  return p?.use_google_subscription?'google':p?.use_chatgpt_subscription?'chatgpt':undefined;
}
export function audioTarget(p?:ChatPreferences){
  const provider=selectedClient(p);
  return provider?provider+':'+((provider==='google'?p?.agy_model:p?.codex_model)||''):'';
}
export function audioRoute(p:ChatPreferences|undefined,models:AudioModel[],stt:boolean):AudioRoute{
  const requested=p?.audio_mode??'hybrid';
  const id=p?.use_google_subscription?p.agy_model:p?.codex_model;
  const supported=models.find(item=>id?item.id===id:item.is_default)?.supports_audio;
  const target=requested!=='classic'&&supported?audioTarget(p):'';
  return {requested,stt,target,mode:target?(stt?requested:'direct'):'classic'};
}

export type Transcript=Array<{channel:string;text:string}>;
type Attempt=(backup:Transcript|undefined,receive:(chunk:string)=>void,requestId:string)=>Promise<string>;
export async function* subscriptionReply(
  signal:AbortSignal, request:Attempt, cancel:(id:string)=>Promise<unknown>,
  fallback?:()=>Promise<Transcript>, timeoutMs=10000
):AsyncGenerator<string|{fallback:true}>{
  let backup:Transcript|undefined;
  for(;;){
    signal.throwIfAborted();
    const id=crypto.randomUUID();
    const timer=new AbortController();
    const active=AbortSignal.any([signal,timer.signal]);
    // Timeout applies only until the first reply. Never replay a partial answer.
    const deadline=fallback&&!backup?setTimeout(()=>timer.abort(),timeoutMs):undefined;
    let started=false;
    try{
      for await(const chunk of subscriptionText(active,receive=>request(backup,receive,id))){
        if(!chunk)continue;
        started=true;
        clearTimeout(deadline);
        yield chunk;
      }
      if(!started)throw new Error('Empty subscription response.');
      return;
    }catch(error){
      clearTimeout(deadline);
      if(active.aborted)await cancel(id).catch(()=>{});
      signal.throwIfAborted();
      if(started||!fallback||backup)throw error;
      yield {fallback:true};
      backup=await fallback();
      if(!backup.length||backup.some(item=>!item.text.trim())){
        const cause=timer.signal.aborted?t('The direct audio request timed out.'):String(error);
        throw new Error(cause+' '+t('Speech recognition returned no text for fallback.'));
      }
    }finally{clearTimeout(deadline);}
  }
}

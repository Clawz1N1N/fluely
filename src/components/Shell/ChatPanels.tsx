import {ArrowUpRight, Camera, CheckCheck, LoaderCircle, MessageCircle, Mic, MicOff, Monitor, MonitorOff, Volume2, VolumeX} from 'lucide-react';
import type {ServiceSnapshot, ShellAction} from '@/lib/overlay/contracts';
import {memo,useEffect,useLayoutEffect,useRef,useState,useMemo} from 'react';
import {AnswerImage} from '../AnswerImage';
import {Markdown} from '@/components/Markdown';
import {t,useI18n} from '@/lib/i18n';
import {conversationEntries,transcriptEntries,type ConversationEntry} from './chat-presentation';
import {Send} from 'lucide-react';
import {messageText} from '@/lib/telegram';
import {TelegramPreview} from './TelegramPreview';

export function ConversationText({entry,isStreaming=false}:{entry:ConversationEntry;isStreaming?:boolean}){
  if(!entry.main&&!entry.side&&!entry.speak)return <Markdown isStreaming={isStreaming}>{entry.text}</Markdown>;
  const blocks=[{text:entry.main,bold:true},{text:entry.side,bold:false},{text:entry.speak,bold:true}].filter((block,index,array)=>block.text&&!array.slice(0,index).some(previous=>previous.text===block.text));
  return <div className="space-y-2">{blocks.map((block,index)=><div key={index} className={block.bold?'font-semibold':''}><Markdown isStreaming={isStreaming}>{block.text!}</Markdown></div>)}</div>;
}
export const ChatPanels=memo(function ChatPanels({snapshot,interactive=false}:{snapshot:ServiceSnapshot;interactive?:boolean}) {
  const {language}=useI18n();
  const [share,setShare]=useState('');
  useEffect(()=>{setShare('');},[interactive,snapshot.session?.id]);
  const conversation=conversationEntries(snapshot);
  const conversationRef=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const pane=conversationRef.current;
    if(!pane)return;
    const follow=()=>{pane.scrollTop=pane.scrollHeight;};
    follow();
    const observer=new ResizeObserver(follow);
    observer.observe(pane);
    if(pane.firstElementChild)observer.observe(pane.firstElementChild);
    return ()=>observer.disconnect();
  },[conversation.length,conversation[conversation.length-1]?.id,snapshot.main,snapshot.side,snapshot.speak,snapshot.session?.id,snapshot.sessionRevision]);
  const time=useMemo(()=>new Intl.DateTimeFormat(language,{hour:'2-digit',minute:'2-digit'}),[language]);
  return <div className="flex min-h-20 flex-1" data-chat-panels>
    <section ref={conversationRef} aria-label={t('Conversation')} className="min-w-0 flex-1 overflow-auto px-4 py-2">
      <div className="min-h-full">
      {!conversation.length&&<div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-white/60">
        <MessageCircle size={20} className="text-teal-200/80"/>{t('Your questions and answers will appear here.')}
      </div>}
      {conversation.map(entry=>{
        if(entry.image_ref&&snapshot.session)return <AnswerImage key={entry.id} sessionId={snapshot.session.id} mediaRef={entry.image_ref}/>;
        const isUser=entry.role==='user';
        return <article key={entry.id} className={isUser?'chat-question':'chat-answer'}>
          <header className="mb-1 flex items-center gap-2 text-[11px]">
            <strong className={isUser?'text-white/80':'text-teal-200'}>{isUser?t('You'):'Fluely'}</strong>
            {entry.timestamp!==undefined&&Number.isFinite(entry.timestamp)&&<time className="text-white/50">{time.format(entry.timestamp)}</time>}
            {interactive&&entry.id!=='live-answer'&&<button type="button" className="inline-flex items-center gap-1 rounded px-1 text-sky-200 hover:bg-white/10"
              onClick={()=>setShare(messageText(entry))}><Send size={12}/>Telegram</button>}
          </header>
          <ConversationText entry={entry} isStreaming={snapshot.busy&&entry.id==='live-answer'}/>
        </article>;
      })}
      </div>
    </section>
    {interactive&&share&&<TelegramPreview message={share} close={()=>setShare('')}/>}
  </div>;
});

interface CaptureControls {
  snapshot: ServiceSnapshot;
  act?: (action: ShellAction)=>Promise<unknown>;
  interactive?: boolean;
  canSend?: boolean;
  canRecord?: boolean;
  levels?: {microphone:number;system:number};
  shortcuts?: Record<string,string>;
}

export function AudioMeters({microphone,system}:{microphone?:number;system?:number}) {
  const levels=[[t('Microphone'),microphone],[t('System audio'),system]] as const;
  return <span className="inline-flex gap-2" aria-label={t('Live input volume')}>
    {levels.map(([label,level])=>{
      if(level===undefined)return null;
      const percent=Number.isFinite(level)?Math.round(Math.max(0,Math.min(1,level))*100):0;
      return <span key={label} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={percent} className="relative h-4 w-1 overflow-hidden rounded-full bg-white/20">
        <span className="absolute bottom-0 w-full bg-teal-300 transition-[height] duration-100" style={{height:percent+'%'}}/>
      </span>;
    })}
  </span>;
}

function TranscriptStream({snapshot,channel,act,canSend,canRecord,interactive,levels,shortcuts}:CaptureControls & {channel:'mic'|'system'}) {
  const {language}=useI18n();
  const mic=channel==='mic';
  const label=t(mic?'Microphone':'System audio');
  const entries=useMemo(()=>transcriptEntries(snapshot.session).filter(event=>event.channel===channel||event.channel==='['+channel+']'),[snapshot.session,channel]);
  const pane=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    if(pane.current)pane.current.scrollTop=pane.current.scrollHeight;
  },[entries.length,entries[entries.length-1]?.id,snapshot.sessionRevision]);
  const formatTime=useMemo(()=>new Intl.DateTimeFormat(language,{hour:'2-digit',minute:'2-digit',second:'2-digit'}),[language]);
  const active=mic?snapshot.micActive:snapshot.systemActive;
  const direct=!snapshot.sleeping&&snapshot.audioRoute?.mode==='direct';
  const transcribing=!direct&&(mic?snapshot.micTranscribing:snapshot.systemTranscribing);
  const Icon=mic?(active?Mic:MicOff):(active?Volume2:VolumeX);
  const sendLabel=t('Send selected sources now');
  const state=t(!active?'Off':direct?'Recording...':transcribing?'Text is being transcribed':'Text is being recorded');
  const action=mic?'send_mic':'send_system';
  return <section className="chat-channel" aria-label={label}>
    <button type="button" className="chat-switch" role="switch" aria-checked={active} aria-label={label}
      title={!active&&!canRecord?t(snapshot.audioRoute?.requested==='classic'?'Speech Provider Required':'This model cannot receive audio. Select speech recognition or an audio-capable subscription model.'):label}
      disabled={!interactive||(!active&&!canRecord)} onClick={()=>void act?.(mic?'toggle_mic':'toggle_system')}>
      <Icon size={15}/><span className="truncate">{label}</span>
      {active&&<AudioMeters {...(mic?{microphone:levels?.microphone}:{system:levels?.system})}/>}
    </button>
    <div ref={pane} className="chat-transcript">
      {!entries.length&&<p className="text-white/55">{t(direct?'Direct audio · no transcript':'Recognized speech will appear here.')}</p>}
      {entries.map(event=><p key={event.id} className="mb-1 whitespace-pre-wrap break-words">
        <span className="mr-1 text-[10px] text-white/55">{Number.isFinite(event.timestamp)?formatTime.format(event.timestamp):''}{event.speaker?' · '+event.speaker:''}</span>{event.text}
      </p>)}
    </div>
    <button type="button" className="chat-send-context" title={[sendLabel,shortcuts?.[action]].filter(Boolean).join(' · ')}
      aria-label={label+' · '+sendLabel+' · '+state} disabled={!interactive||!canSend||!active}
      onClick={()=>void act?.(action)}>
      {active&&(transcribing?<LoaderCircle size={12} className="animate-spin"/>:<span className="size-1.5 rounded-full bg-rose-400"/>)}
      {state}{active&&<ArrowUpRight size={13}/>}
    </button>
  </section>;
}

export function TranscriptStreams(props:CaptureControls) {
  const {snapshot,interactive,canSend,act,shortcuts}=props;
  const supported=snapshot.screenSupported;
  const active=supported&&snapshot.screenActive;
  const Icon=active?Monitor:MonitorOff;
  const disabled=!interactive||!supported;
  const message=t('This model does not support images.');
  return <div className="chat-channels" aria-label={t('Transcript')}>
    <TranscriptStream {...props} channel="mic"/>
    <TranscriptStream {...props} channel="system"/>
    <section className="chat-channel" aria-label={t('Screen')}>
      <button type="button" role="switch" aria-checked={active} className="chat-switch"
        title={supported?t('Screen vision'):message} disabled={disabled} onClick={()=>void act?.('toggle_screen')}>
        <Icon size={15}/>{t('Screen')}
      </button>
      <div className="chat-transcript text-white/70">
        {!supported?message:active?t('Every {seconds} s',{seconds:snapshot.captureInterval}):t('Off')}
      </div>
      <button type="button" className="chat-send-context" disabled={disabled||!canSend}
        title={supported?[t(active?'Send selected sources now':'Send screenshot now'),shortcuts?.send_screen].filter(Boolean).join(' · '):message} aria-label={t(active?'Send selected sources now':'Send screenshot now')} onClick={()=>void act?.('send_screen')}>
        <Camera size={13}/>{t('Send now')}<ArrowUpRight size={13}/>
      </button>
    </section>
  </div>;
}

export function AudioRouteStatus({snapshot}:{snapshot:ServiceSnapshot}){
  const route=snapshot.audioRoute;
  if(!route||snapshot.sleeping||(!route.target&&!route.stt))return null;
  const noBackup=route.requested==='hybrid'&&route.mode==='direct';
  const label=t(snapshot.audioFallback?'Text fallback':noBackup?'Direct audio · no backup':
    route.mode==='hybrid'?'Hybrid audio':route.mode==='direct'?'Direct audio':'Transcript only');
  const hint=snapshot.audioFallback?t('Audio request failed. Retrying with the transcript.'):
    noBackup?t('Hybrid audio needs speech recognition for text fallback.'):label;
  return <span role="status" title={hint} className={'max-w-[42%] truncate pb-1 text-[11px] '+(noBackup||snapshot.audioFallback?'text-amber-200':'text-white/70')}>{label}</span>;
}

type Dispatch=NonNullable<ServiceSnapshot['lastSent']>;
export function SendActivity({lastSent}:{lastSent:Dispatch|null}) {
  const {language}=useI18n();
  const [history,setHistory]=useState<Dispatch[]>([]);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if(!lastSent){setHistory([]);setOpen(false);return;}
    setHistory(previous=>previous[0]?.at===lastSent.at ? previous : [lastSent,...previous.slice(0,19)]);
  },[lastSent?.at]);
  if(!lastSent)return null;
  const time=new Intl.DateTimeFormat(language,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const summary=(entry:Dispatch)=>[
    t('Sent at {time}',{time:time.format(entry.at)}),
    entry.mic&&t('Microphone')+' × '+entry.mic,
    entry.system&&t('System audio')+' × '+entry.system,
    entry.frames&&t('Screenshots')+' × '+entry.frames,
  ].filter(Boolean).join(' · ');
  return <div className="relative shrink-0 px-3 pb-1 text-[11px] text-teal-100">
    <button type="button" className="flex max-w-full items-center gap-1.5" aria-expanded={open}
      title={t('Send history')} onClick={()=>setOpen(!open)}>
      <CheckCheck size={14}/><span aria-live="polite">{summary(lastSent)}</span>
    </button>
    {open&&<ol className="chat-popover left-3 right-3" aria-label={t('Send history')}>
      {history.map(entry=><li className="px-2 py-1" key={entry.at}>{summary(entry)}</li>)}
    </ol>}
  </div>;
}

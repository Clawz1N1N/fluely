import type {ServiceSnapshot} from '@/lib/overlay/contracts';
import {useEffect,useRef} from 'react';
import {Markdown} from '@/components/Markdown';
import {t,useI18n} from '@/lib/i18n';
import {conversationEntries,transcriptEntries,type ConversationEntry} from './chat-presentation';

export function ConversationText({entry,isStreaming=false}:{entry:ConversationEntry;isStreaming?:boolean}){
  if(!entry.main&&!entry.side&&!entry.speak)return <Markdown isStreaming={isStreaming}>{entry.text}</Markdown>;
  const blocks=[{text:entry.main,bold:true},{text:entry.side,bold:false},{text:entry.speak,bold:true}].filter((block,index,array)=>block.text&&!array.slice(0,index).some(previous=>previous.text===block.text));
  return <div className="space-y-2">{blocks.map((block,index)=><div key={index} className={block.bold?'font-semibold':''}><Markdown isStreaming={isStreaming}>{block.text!}</Markdown></div>)}</div>;
}
export function ChatPanels({snapshot}:{snapshot:ServiceSnapshot}){
  const {language}=useI18n();
  const conversation=conversationEntries(snapshot);
  const conversationRef=useRef<HTMLElement>(null);
  const followingConversation=useRef(true);
  useEffect(()=>{if(followingConversation.current&&conversationRef.current)conversationRef.current.scrollTop=conversationRef.current.scrollHeight;},[conversation.length,snapshot.main,snapshot.side,snapshot.speak]);
  const time=(timestamp?:number)=>timestamp&&Number.isFinite(timestamp)?new Intl.DateTimeFormat(language,{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(timestamp)):null;
  return <div className="flex min-h-0 flex-1 p-2" data-chat-panels>
    <section ref={conversationRef} onScroll={event=>{const node=event.currentTarget;followingConversation.current=node.scrollHeight-node.scrollTop-node.clientHeight<40;}} aria-label={t('Conversation')} className="min-w-0 flex-1 overflow-auto rounded border border-white/15 p-2">
      <h2 className="sticky top-0 mb-2 text-[10px] uppercase text-white/60">{t('Conversation')}</h2>
      {!conversation.length&&<p className="text-xs text-white/40">{t('Your questions and answers will appear here.')}</p>}
      {conversation.map(entry=><article key={entry.id} className="mb-3 break-words border-b border-white/10 pb-2 text-sm"><p className="mb-1 text-[10px] text-white/50">{entry.role==='user'?t('You'):'Fluely'}{time(entry.timestamp)&&` · ${time(entry.timestamp)}`}</p><ConversationText entry={entry} isStreaming={snapshot.busy&&entry.id==='live-answer'}/></article>)}
    </section>
  </div>;
}
function TranscriptStream({snapshot,channel,label}:{snapshot:ServiceSnapshot;channel:'mic'|'system';label:string}){
  const {language}=useI18n();
  const entries=transcriptEntries(snapshot.session).filter(event=>event.channel===channel||event.channel==='['+channel+']');
  const pane=useRef<HTMLDivElement>(null);
  const follow=useRef(true);
  useEffect(()=>{if(follow.current&&pane.current)pane.current.scrollTop=pane.current.scrollHeight;},[entries.length,entries[entries.length-1]?.id,snapshot.sessionRevision]);
  const formatTime=new Intl.DateTimeFormat(language,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  return <section className="min-w-0 rounded border border-white/15" aria-label={label}>
    <h2 className="border-b border-white/10 px-2 py-1 text-[10px] font-medium text-white/70">{label}</h2>
    <div ref={pane} className="h-14 overflow-auto px-2 py-1 text-xs" onScroll={event=>{
      const element=event.currentTarget; follow.current=element.scrollHeight-element.clientHeight-element.scrollTop<20;
    }}>
      {!entries.length&&<p className="text-white/40">{t('Recognized speech will appear here.')}</p>}
      {entries.map(event=><p key={event.id} className="mb-1 whitespace-pre-wrap break-words">
        <span className="mr-1 text-[10px] text-white/55">{Number.isFinite(event.timestamp)?formatTime.format(event.timestamp):''}{event.speaker?' · '+event.speaker:''}</span>{event.text}
      </p>)}
    </div>
  </section>;
}

export function TranscriptStreams({snapshot}:{snapshot:ServiceSnapshot}){
  return <div className="grid shrink-0 grid-cols-2 gap-2 px-2" aria-label={t('Transcript')}>
    <TranscriptStream snapshot={snapshot} channel="mic" label={t('Microphone')}/>
    <TranscriptStream snapshot={snapshot} channel="system" label={t('System audio')}/>
  </div>;
}

export function AudioMeters({microphone,system}:{microphone:number;system:number}){
  const clamp=(level:number)=>Number.isFinite(level)?Math.max(0,Math.min(1,level)):0;
  return <div className="flex shrink-0 items-center justify-center gap-5 px-3 pb-1" aria-label={t('Live input volume')}>
    {[[t('Microphone'),microphone],[t('System audio'),system]].map(([label,level])=><div key={String(label)} className="flex items-center gap-1.5 text-[10px] text-white/60"><div role="meter" aria-label={String(label)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamp(Number(level))*100)} className="relative h-7 w-2 overflow-hidden rounded bg-white/15"><div className="absolute bottom-0 w-full bg-emerald-400 transition-[height] duration-100" style={{height:`${clamp(Number(level))*100}%`}}/></div><span>{label}</span></div>)}
  </div>;
}

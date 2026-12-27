import {t,useI18n} from '@/lib/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { ArrowUp, AudioLines, ChevronsLeft, ChevronsRight, Eraser, ImagePlus, Pause, PencilLine, Play, ScanLine, Send, Square, X } from 'lucide-react';
import { useServiceSnapshot } from '@/hooks/useServiceSnapshot';
import { useShellDrag } from './useShellDrag';
import { requestCounts } from './ShellControls';
import { ChatQuickControls } from './ChatQuickControls';
import { Shimmer } from './Shimmer';
import {AudioRouteStatus,ChatPanels,SendActivity,TranscriptStreams} from './ChatPanels';
import {SessionPicker} from './SessionPicker';
import {useAudioLevels} from '@/hooks/useAudioLevels';
import {ChatAttachments} from './ChatAttachments';
import {attachmentPrompt,attachmentImages,attachmentFiles,type ChatAttachment} from '@/lib/overlay/document-attachments';
import {LiveScreen} from '../LiveScreen';
import './chat.css';
import {ContextIndicator} from './ContextIndicator';
import {Volume2,VolumeX} from 'lucide-react';
import {SendCountdown} from './SendCountdown';
import {SubscriptionLimits} from './SubscriptionLimits';
import {TelegramMirrors} from '../TelegramMirrors';

/** The answer window is a view of the persistent hidden-main service. */
export const AnswerWindow: React.FC = () => {
  useI18n();
  const { snapshot, act, connectionError } = useServiceSnapshot();
  const levels=useAudioLevels();
  const [input, setInput] = useState('');
  const [attachments,setAttachments]=useState<ChatAttachment[]>([]);
  const [attachmentsLoading,setAttachmentsLoading]=useState(false);
  useEffect(()=>{setAttachments([]);setInput('');setFocusError(null);},[snapshot.session?.id,snapshot.sessionRevision]);
  const [focusError, setFocusError] = useState<string | null>(null);
  const [interactive,setInteractive]=useState(false);
  const [interactionShortcut,setInteractionShortcut]=useState('Shift + \\');
  const [sendShortcuts,setSendShortcuts]=useState<Record<string,string>>({});
  const [now, setNow] = useState(Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const focusRevision = useRef(0);
  const policyQueue = useRef<Promise<unknown>>(Promise.resolve());
  const drag = useShellDrag('free');

  // Serialize policy changes so a delayed enable cannot overtake a blur/close.
  const setEditing = useCallback((enabled: boolean) => {
    const next = policyQueue.current.catch(() => {}).then(() => invoke('set_answer_editing', { editing: enabled }));
    policyQueue.current = next;
    return next;
  }, []);
  const endEditing = useCallback(() => {
    focusRevision.current++;
    setInteractive(false);
    void setEditing(false).catch(() => { if (mounted.current) setFocusError('Не вдалося завершити введення.'); });
  }, [setEditing]);
  const beginEditing = useCallback(async () => {
    const revision = ++focusRevision.current;
    try {
      await setEditing(true);
      if (!mounted.current || revision !== focusRevision.current) return;
      setInteractive(true);
      setFocusError(null);
      inputRef.current?.focus();
    } catch { if (mounted.current) setFocusError('Не вдалося активувати поле запиту.'); }
  }, [setEditing]);
  useEffect(() => {
    let disposed=false,off:UnlistenFn|undefined;
    const refreshShortcut=()=>invoke<Record<string,string>>('get_registered_shortcuts').then(bindings=>{
      if(!disposed){setInteractionShortcut(bindings.answer_interaction??t('Shortcut disabled'));setSendShortcuts(bindings);}
    }).catch(console.error);
    void refreshShortcut();
    let stopShortcuts:UnlistenFn|undefined;
    void listen('shortcuts-updated',()=>void refreshShortcut()).then(stop=>{if(disposed)stop();else stopShortcuts=stop;}).catch(console.error);
    let received=false;
    void listen<boolean>('answer-interaction-changed',event=>{
      if(disposed)return;
      received=true;setInteractive(event.payload);
      if(!event.payload)inputRef.current?.blur();
    }).then(async stop=>{
      if(disposed){stop();return;}off=stop;
      const value=await invoke<boolean>('get_answer_interaction');
      if(!disposed&&!received)setInteractive(value);
    }).catch(console.error);
    return()=>{disposed=true;off?.();stopShortcuts?.();};
  },[]);
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let stop: UnlistenFn | undefined;
    void listen('answer-focus-input', () => { if (!disposed) void beginEditing(); }).then(unlisten => {
      if (disposed) unlisten(); else stop = unlisten;
    }).catch(console.error);
    // Native hide_answer exits interaction. The initial snapshot is not a hide event.
    return () => { disposed = true; mounted.current = false; stop?.(); focusRevision.current++; };
  }, [beginEditing]);
  useEffect(() => {
    if (!snapshot.nextAllowedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [snapshot.nextAllowedAt]);

  const close = async () => {
    inputRef.current?.blur();
    endEditing();
    try { await policyQueue.current; await invoke('close_answer_window'); }
    catch { setFocusError('Не вдалося закрити вікно.'); }
  };
  const sendQuestion = async () => {
    if (attachmentsLoading || (!input.trim()&&!attachments.length) || !snapshot.ready || !snapshot.availability.brain || snapshot.sleeping) return;
    try{
      const question=[input.trim()||t('Analyze the attached files'),attachmentPrompt(attachments)].filter(Boolean).join('\n\n');
      if (await act('ask', question,{images:attachmentImages(attachments),files:attachmentFiles(attachments)})){setInput('');setAttachments([]);}
    }catch(error){setFocusError(error instanceof Error?error.message:String(error));}
  };
  const wait = snapshot.nextAllowedAt ? Math.max(0, Math.ceil((snapshot.nextAllowedAt - now) / 1000)) : 0;
  const status = !snapshot.ready ? t('Підключення…') : snapshot.sleeping ? t('Sleep mode') : snapshot.neutral ? (wait ? t('Wait: {seconds} s',{seconds:wait}) : t('Запити призупинено')) : snapshot.busy ? t('Готуємо відповідь…') : snapshot.currentModel ?? t('Готово');

  const enabled=interactive&&snapshot.ready&&!snapshot.sleeping;
  const canSend=enabled&&snapshot.availability.brain;
  const canRecord=snapshot.availability.stt||!!snapshot.audioRoute?.target;
  const canScreen=canSend&&snapshot.screenSupported;
  const counts=requestCounts(snapshot);
  const playback=[
    ['tts_seek_back',t('Озвучення назад'),ChevronsLeft],
    ['tts_pause',snapshot.tts.paused?t('Продовжити озвучення'):t('Пауза озвучення'),snapshot.tts.paused?Play:Pause],
    ['tts_stop',t('Зупинити озвучення'),Square],
    ['tts_seek_forward',t('Озвучення вперед'),ChevronsRight],
  ] as const;

  return <div
    ref={chatRef}
    className="chat-shell"
    style={{ backgroundColor: `rgba(17,22,30,${interactive?1:snapshot.shell.answer_opacity})`,pointerEvents:interactive?'auto':'none',textShadow:interactive?'none':'0 1px 2px #000' }}
    data-interactive={interactive}
    data-session-revision={snapshot.sessionRevision}
    data-mode={snapshot.shell.ui_mode}
    onKeyDown={event => { if (event.key === 'Escape') { inputRef.current?.blur(); endEditing(); } }}
  >
    <Shimmer enabled={snapshot.shell.shimmer} speed={snapshot.shell.shimmer_speed}/>
    <div className="chat-header" {...(interactive?drag.handlers:{})}>
      <AudioLines size={17} className="text-teal-300"/><strong>Fluely</strong>
      <span className="min-w-0 flex-1 truncate text-[11px] text-white/70" id="rate-limit-status"
        aria-live="polite" title={status}><SubscriptionLimits snapshot={snapshot} fallback={counts}/> · {status}</span>
      <div className="flex items-center" aria-label={t('Speech playback')}>
        <button type="button" className="chat-icon" role="switch" aria-checked={snapshot.tts.enabled}
          aria-label={t('Speech playback')} disabled={!enabled}
          title={t(snapshot.tts.enabled?'Mute narration':'Enable narration')} onClick={()=>void act('tts')}>
          {snapshot.tts.enabled?<Volume2 size={16}/>:<VolumeX size={16}/>}
        </button>
        {playback.map(([action,label,Icon])=><button key={action} type="button" className="chat-icon"
          aria-label={label} title={label} onClick={()=>void act(action)}
          disabled={!interactive||(!snapshot.tts.speaking&&!snapshot.tts.paused)}><Icon size={14}/></button>)}
      </div>
      <span className="chat-shortcut" aria-label={t('Chat interaction shortcut')}
        title={t('Use this shortcut to move, resize or type in the chat. Press Escape to finish.')}>
        {interactive?t('Interaction · Escape to finish'):interactionShortcut}
      </span>
      <button type="button" className="chat-icon" onClick={() => void close()} aria-label={t('Закрити відповідь')}><X size={16}/></button>
    </div>
    {(connectionError || focusError || snapshot.error) && <p role="alert" className="mx-3 mt-1 max-h-16 shrink-0 overflow-auto break-words rounded-lg bg-rose-500/10 px-3 py-1 text-xs text-rose-200">{connectionError ?? focusError ?? snapshot.error}</p>}
    <ChatPanels snapshot={snapshot} interactive={enabled}/>
    <div className="flex shrink-0 items-center justify-between gap-2 pr-3">
      <div className="min-w-0 flex-1"><SendActivity key={snapshot.session?.id} lastSent={snapshot.lastSent}/></div>
      <AudioRouteStatus snapshot={snapshot}/>
      <SendCountdown snapshot={snapshot}/>
    </div>
    <TranscriptStreams snapshot={snapshot} interactive={enabled} canRecord={canRecord}
      canSend={canSend} act={act} levels={levels} shortcuts={sendShortcuts}/>
    <div className="chat-tools">
      <SessionPicker interactive={interactive} sessionId={snapshot.session?.id} title={snapshot.session?.title} act={act}/>
      <button type="button" className="chat-icon" disabled={!canSend||(!snapshot.micActive&&!snapshot.systemActive)}
        aria-label={t('Send selected sources now')} title={[t('Send selected sources now'),sendShortcuts.send_transcript].filter(Boolean).join(' · ')}
        onClick={()=>void act('send_transcript')}><Send size={14}/></button>
      <button type="button" className="chat-icon" role="switch" aria-checked={snapshot.continuous}
        title={t('Auto Mode')} aria-label={t('Auto Mode')}
        disabled={!enabled||(!snapshot.continuous&&(!canSend||(!snapshot.screenSupported&&!canRecord)))}
        onClick={()=>void act('continuous')}><ScanLine size={16}/></button>
      <button type="button" className="chat-icon" role="switch" aria-checked={snapshot.screenMarksEnabled}
        disabled={!enabled} title={t('Screen annotations')} aria-label={t('Screen annotations')}
        onClick={()=>void act('screen_marks')}><PencilLine size={15}/></button>
      {snapshot.screenMarksEnabled&&<button type="button" className="chat-icon" disabled={!enabled}
        title={t('Clear annotations')} aria-label={t('Clear annotations')} onClick={()=>void act('clear_screen_marks')}>
        <Eraser size={15}/>
      </button>}
      <button type="button" className="chat-icon" role="switch" aria-checked={snapshot.allowScreenCapture}
        disabled={!enabled||(!canScreen&&!snapshot.allowScreenCapture)}
        title={t('Allow AI screenshots')} aria-label={t('Allow AI screenshots')} onClick={()=>void act('allow_screen_capture')}>
        <ImagePlus size={16}/>
      </button>
      <LiveScreen disabled={!interactive} inactive={!snapshot.answerVisible||snapshot.sleeping}/>
      <TelegramMirrors disabled={!interactive}/>
      <ContextIndicator snapshot={snapshot}/>
    </div>
    <div className="chat-composer">
      <ChatAttachments attachments={attachments} onChange={setAttachments} onLoading={setAttachmentsLoading}
        onError={setFocusError} disabled={!interactive||snapshot.busy}
        scopeKey={`${snapshot.session?.id??'new'}:${snapshot.sessionRevision}`} dropTarget={chatRef}/>
      <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={event => { event.preventDefault(); void sendQuestion(); }}>
        <input
          ref={inputRef} value={input} tabIndex={interactive?0:-1} onChange={event => setInput(event.target.value)}
          readOnly={!interactive}
          placeholder={interactive?t('Запитайте…'):t('{shortcut} — move and type',{shortcut:interactionShortcut})} aria-label={t('Запит до помічника')}
          className="min-w-0 flex-1 bg-transparent px-1 py-1 text-sm outline-none"
        />
        <button type="submit" disabled={attachmentsLoading || (!input.trim()&&!attachments.length) || !canSend}
          className="chat-submit" title={t('Send')} aria-label={t('Send')}><ArrowUp size={17}/></button>
      </form>
    </div>
    <ChatQuickControls interactive={interactive}/>
  </div>;
};

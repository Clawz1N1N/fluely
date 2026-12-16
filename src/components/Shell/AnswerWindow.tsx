import {t,useI18n} from '@/lib/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { Pause, Play, Square, X } from 'lucide-react';
import { useServiceSnapshot } from '@/hooks/useServiceSnapshot';
import { useShellDrag } from './useShellDrag';
import { requestCounts } from './ShellControls';
import { ChatQuickControls } from './ChatQuickControls';
import { Shimmer } from './Shimmer';
import {ChatPanels,AudioMeters,TranscriptStreams} from './ChatPanels';
import {SessionPicker} from './SessionPicker';
import {useAudioLevels} from '@/hooks/useAudioLevels';
import {ChatAttachments} from './ChatAttachments';
import {attachmentPrompt,attachmentImages,attachmentFiles,type ChatAttachment} from '@/lib/overlay/document-attachments';
import {LiveScreen} from '../LiveScreen';
import {ContextIndicator} from './ContextIndicator';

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
  const editing = useRef(false);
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
    editing.current = false;
    setInteractive(false);
    void setEditing(false).catch(() => { if (mounted.current) setFocusError('Не вдалося завершити введення.'); });
  }, [setEditing]);
  const beginEditing = useCallback(async () => {
    const revision = ++focusRevision.current;
    try {
      await setEditing(true);
      if (!mounted.current || revision !== focusRevision.current) return;
      editing.current = true;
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
    void listen<boolean>('answer-interaction-changed',event=>{
      if(disposed)return;
      editing.current=event.payload;setInteractive(event.payload);
      if(!event.payload)inputRef.current?.blur();
    }).then(async stop=>{
      if(disposed){stop();return;}off=stop;
      const value=await invoke<boolean>('get_answer_interaction');
      if(!disposed){editing.current=value;setInteractive(value);}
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
    return () => { disposed = true; mounted.current = false; stop?.(); endEditing(); };
  }, [beginEditing, endEditing]);
  useEffect(() => {
    if (!snapshot.answerVisible) { inputRef.current?.blur(); endEditing(); }
  }, [snapshot.answerVisible, endEditing]);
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
  const status = !snapshot.ready ? t('Підключення…') : snapshot.neutral ? (wait ? t('Wait: {seconds} s',{seconds:wait}) : t('Запити призупинено')) : snapshot.busy ? t('Готуємо відповідь…') : snapshot.currentModel ?? t('Готово');

  return <div
    ref={chatRef}
    className="relative flex h-full w-full flex-col overflow-hidden rounded-lg border border-white/50 text-white"
    style={{ backgroundColor: `rgba(23,23,23,${interactive?1:snapshot.shell.answer_opacity})`,pointerEvents:interactive?'auto':'none',textShadow:interactive?'none':'0 1px 2px #000' }}
    data-interactive={interactive}
    data-session-revision={snapshot.sessionRevision}
    data-mode={snapshot.shell.ui_mode}
    onKeyDown={event => { if (event.key === 'Escape') { inputRef.current?.blur(); endEditing(); } }}
  >
    <Shimmer enabled={snapshot.shell.shimmer} speed={snapshot.shell.shimmer_speed}/>
    <div className="flex cursor-move items-center justify-between border-b border-white/20 px-3 py-2" {...(interactive?drag.handlers:{})}>
      <span className="text-xs font-medium">Fluely {interactive?`· ${t('Interaction · Escape to finish')}`:''}</span>
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-white/60" id="rate-limit-status" aria-live="polite" title={requestCounts(snapshot)}>{status} · {requestCounts(snapshot)}</span>
        <button type="button" className="rounded p-1 hover:bg-neutral-700" onClick={() => void close()} aria-label={t("Закрити відповідь")}><X className="h-4 w-4" /></button>
      </div>
    </div>
    {(connectionError || focusError || snapshot.error) && <p role="alert" className="px-3 py-1 text-xs text-red-300">{connectionError ?? focusError ?? snapshot.error}</p>}
    <ChatPanels snapshot={snapshot}/>
    <TranscriptStreams snapshot={snapshot}/>
    <div className="flex shrink-0 items-center justify-between px-2">
      <AudioMeters microphone={levels.microphone} system={levels.system}/>
        <div className="flex gap-2" aria-label={t('Speech playback')}>
          <button type="button" title={t("Назад")} aria-label={t("Озвучення назад")} onClick={() => void act('tts_seek_back')}>«</button>
          <button type="button" aria-label={snapshot.tts.paused ? t("Продовжити озвучення") : t("Пауза озвучення")} onClick={() => void act('tts_pause')} disabled={!snapshot.tts.speaking && !snapshot.tts.paused}>{snapshot.tts.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}</button>
          <button type="button" aria-label={t("Зупинити озвучення")} onClick={() => void act('tts_stop')}><Square className="h-3 w-3" /></button>
          <button type="button" title={t("Вперед")} aria-label={t("Озвучення вперед")} onClick={() => void act('tts_seek_forward')}>»</button>
        </div>
    </div>
    <div className="flex shrink-0 flex-wrap gap-1 px-2 pb-1 text-[10px]">
      <button type="button" disabled={!interactive||!snapshot.ready||snapshot.sleeping||!snapshot.availability.brain} className="rounded border border-white/20 px-1.5 py-1 disabled:opacity-40" title={sendShortcuts.send_transcript} onClick={()=>void act('send_transcript')}>{t('Send transcript now')}</button>
      <button type="button" disabled={!interactive||!snapshot.ready||snapshot.sleeping||!snapshot.availability.brain} className="rounded border border-white/20 px-1.5 py-1 disabled:opacity-40" title={sendShortcuts.send_screen} onClick={()=>void act('send_screen')}>{t('Send screenshot now')}</button>
      <LiveScreen disabled={!interactive} inactive={!snapshot.answerVisible||snapshot.sleeping}/>
      <button type="button" role="switch" aria-checked={snapshot.screenMarksEnabled} disabled={!interactive||snapshot.sleeping} className="rounded border border-white/20 px-1.5 py-1 aria-checked:bg-sky-700 disabled:opacity-40" onClick={()=>void act('screen_marks')}>{t('Screen annotations')}</button>
      {snapshot.screenMarksEnabled&&<button type="button" disabled={!interactive||snapshot.sleeping} className="rounded border border-white/20 px-1.5 py-1 disabled:opacity-40" onClick={()=>void act('clear_screen_marks')}>{t('Clear annotations')}</button>}
      <button type="button" role="switch" aria-checked={snapshot.allowScreenCapture} disabled={!interactive||snapshot.sleeping} className="rounded border border-white/20 px-1.5 py-1 aria-checked:bg-sky-700 disabled:opacity-40" onClick={()=>void act('allow_screen_capture')}>{t('Allow AI screenshots')}</button>
    </div>
    <SessionPicker interactive={interactive} sessionId={snapshot.session?.id} title={snapshot.session?.title} act={act}/>
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 px-2"><ChatAttachments attachments={attachments} onChange={setAttachments} onLoading={setAttachmentsLoading} onError={setFocusError} disabled={!interactive||snapshot.busy} scopeKey={`${snapshot.session?.id??'new'}:${snapshot.sessionRevision}`} dropTarget={chatRef}/><ContextIndicator snapshot={snapshot}/></div>
    <form className="flex gap-2 border-t border-neutral-700 p-2" onSubmit={event => { event.preventDefault(); void sendQuestion(); }}>
      <input
        ref={inputRef} value={input} tabIndex={-1} onChange={event => setInput(event.target.value)}
        readOnly={!interactive}
        placeholder={interactive?t("Запитайте…"):t('{shortcut} — move and type',{shortcut:interactionShortcut})} aria-label={t("Запит до помічника")}
        className="min-w-0 flex-1 rounded border border-white/20 bg-transparent px-2 py-1 text-sm outline-none"
      />
      <button type="submit" disabled={attachmentsLoading || (!input.trim()&&!attachments.length) || !snapshot.ready || !snapshot.availability.brain || snapshot.sleeping} className="rounded bg-blue-600 px-3 py-1 text-sm disabled:opacity-40">{t("Надіслати")}</button>
    </form>
    <ChatQuickControls interactive={interactive} shortcut={<span className="max-w-[35%] shrink-0 text-right text-[10px] leading-tight text-white/60" aria-label={t('Chat interaction shortcut')}>{interactionShortcut} · {interactive?t('Interaction · Escape to finish'):t('Move and type')}</span>}/>
  </div>;
};

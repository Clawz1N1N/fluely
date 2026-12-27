import { CameraOff, Camera, Moon, MessageSquare, Mic, Settings, Square, Eye, Volume2, Captions, PencilLine } from 'lucide-react';
import { LAYOUT_ACTIONS } from '@/lib/overlay/layout';
import {t,useI18n} from '@/lib/i18n';
import type { ServiceSnapshot, ShellAction } from '@/lib/overlay/contracts';
import type {NeuralAvailability} from '@/lib/overlay/neural-availability';

export const SHELL_ACTIONS = LAYOUT_ACTIONS;
export type ButtonAction = typeof SHELL_ACTIONS[number];
export const ACTION_LABELS: Record<ButtonAction, string> = {
  listen: 'Слухати', screenshot: 'Знімок екрана', continuous: 'Screen vision',
  screen_text:'On-screen answers', screen_marks:'Draw on screen',
  answer: 'Відповідь', chat: 'Чат', tts: 'Озвучення', mode: 'Sleep mode', settings: 'Налаштування',
};
const ICONS = { listen: Mic, screenshot: Camera, continuous: Eye, answer: MessageSquare, chat: Square, tts: Volume2, mode: Moon, settings: Settings, screen_text: Captions, screen_marks: PencilLine };
export function actionIsDisabled(action:ButtonAction,state:ServiceSnapshot&{availability?:NeuralAvailability}){
  if(action==='settings')return false;
  if(!state.ready||(state.sleeping&&action!=='mode'))return true;
  const available=state.availability;
  if(!available)return false;
  const canRecord=available.stt||!!state.audioRoute?.target;
  switch(action){
    case 'listen':return !state.listening&&!canRecord;
    case 'screenshot':return !available.brain||!state.screenSupported;
    case 'continuous':return !state.continuous&&(!available.brain||(!state.screenSupported&&!canRecord));
    case 'answer':return !state.answerVisible&&!available.brain;
    case 'chat':return !available.brain;
    case 'screen_text':return !state.screenTextEnabled&&!available.brain;
    case 'screen_marks':return !state.screenMarksEnabled&&!available.brain;
    case 'tts':return !state.tts.speaking&&!state.tts.paused&&!available.tts;
    case 'mode':return !state.sleeping&&(!available.brain||!available.stt);
    default:return false;
  }
}

export function actionIsActive(action: ButtonAction, state: ServiceSnapshot) {
  switch (action) {
    case 'mode':return state.sleeping;
    case 'listen': return state.listening;
    case 'continuous': return state.continuous;
    case 'answer': case 'chat': return state.answerVisible;
    case 'tts': return state.tts.enabled;
    case 'screen_text':return state.screenTextEnabled;
    case 'screen_marks':return state.screenMarksEnabled;
    default: return false;
  }
}

export function ActionIcon({ action, screenSupported=true }: { action: ButtonAction;screenSupported?:boolean }) {
  const Icon = action==='screenshot'&&!screenSupported?CameraOff:ICONS[action];
  return <Icon className="h-5 w-5" />;
}

export function serviceStatus(state:ServiceSnapshot):string {
  if(state.error)return t(state.error);
  if(state.sleeping)return t('Sleep mode · system audio only');
  const seconds=state.nextAllowedAt?Math.max(0,Math.ceil((state.nextAllowedAt-Date.now())/1000)):0;
  if(state.neutral)return seconds?t('Neutral mode · {seconds} s',{seconds}):t('Запити призупинено');
  return state.currentModel??(state.listening?t('Слухаємо'):t('Готово'));
}
export function requestCounts(state:ServiceSnapshot):string {
  const units=[t('s'),t('min'),t('h'),t('day')];
  return (['per_second','per_minute','per_hour','per_day'] as const)
    .map((period,index)=>`${units[index]} ${state.requestCounts[period]}/${state.requestLimits[period]||'∞'}`).join(' · ');
}
export function ServiceBadge({snapshot}:{snapshot:ServiceSnapshot}) {
  return <span role="status" title={`${serviceStatus(snapshot)} · ${requestCounts(snapshot)}`} className="max-w-full overflow-hidden text-ellipsis text-[9px] text-white/80">{serviceStatus(snapshot)}</span>;
}

export function ShellControls({ snapshot, act, actions=SHELL_ACTIONS }: {
  snapshot: ServiceSnapshot;
  act: (action: ShellAction, question?: string) => Promise<unknown>;
  actions?:readonly ButtonAction[];
}) {
  useI18n();
  return <>{actions.map(action => <button
    key={action} type="button" title={t(ACTION_LABELS[action])} aria-label={t(ACTION_LABELS[action])}
    aria-pressed={actionIsActive(action, snapshot)} disabled={actionIsDisabled(action,snapshot)}
    onClick={() => void act(action)}
    style={{backgroundColor:`rgba(${actionIsActive(action,snapshot)?'29,78,216':'23,23,23'},${snapshot.shell.button_opacities[action]??0.28})`}}
    className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/20 text-white hover:border-white/70 disabled:opacity-40"
  ><ActionIcon action={action} screenSupported={snapshot.screenSupported}/></button>)}</>;
}

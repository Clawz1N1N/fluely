import { AudioLines, BrainCircuit, RefreshCw, ScanEye, Volume2 } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import type { ProviderKind } from '@/lib/overlay/provider-types';
import type { ProviderSource } from './ai-settings-config';

const modules = [
  ['brain', 'Reasoning', BrainCircuit],
  ['stt', 'Speech recognition', AudioLines],
  ['tts', 'Text-to-speech', Volume2],
  ['vision', 'Vision', ScanEye],
] as const;
const sources = [['cloud', 'Cloud providers'], ['local', 'Local engines'], ['system', 'System']] as const;

interface NavigationProps {
  kind: ProviderKind;
  source: ProviderSource;
  onKind(value: ProviderKind): void;
  onSource(value: ProviderSource): void;
  onRefresh(): void;
  busy?: boolean;
}

export function AISettingsNavigation({kind, source, onKind, onSource, onRefresh, busy = false}: NavigationProps) {
  const {t} = useI18n();
  return <div className="space-y-4 @container">
    <div className="grid grid-cols-2 @min-[580px]:grid-cols-4 gap-2" role="group" aria-label={t('AI modules')}>
      {modules.map(([id, label, Icon]) =>
        <button key={id} type="button" aria-pressed={kind===id}
          className={`flex items-center gap-2.5 rounded-xl border px-3 py-3 text-left text-sm font-medium transition-colors ${kind===id ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'bg-card text-muted-foreground hover:text-foreground hover:bg-accent'}`}
          onClick={()=>onKind(id)}>
          <Icon aria-hidden className="size-5 shrink-0"/><span className="min-w-0 wrap-anywhere">{t(label)}</span>
        </button>
      )}
    </div>
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <div className="flex flex-wrap gap-1 rounded-xl border bg-muted p-1" role="group" aria-label={t('Provider source')}>
        {sources.filter(([id])=>id!=='system'||kind==='stt'||kind==='tts').map(([id,label])=>
          <button key={id} type="button" aria-pressed={source===id}
            className={`grow rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${source===id?'bg-white text-zinc-950 shadow-sm hover:bg-white':'text-muted-foreground hover:text-foreground'}`}
            onClick={()=>onSource(id)}>{t(label)}</button>
        )}
      </div>
      <button type="button" className="inline-flex items-center gap-2 rounded-lg px-2 py-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
        disabled={busy} onClick={onRefresh}><RefreshCw aria-hidden className={busy?'size-4 motion-safe:animate-spin':'size-4'}/>{t('Refresh providers')}</button>
    </div>
  </div>;
}

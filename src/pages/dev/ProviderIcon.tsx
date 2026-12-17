import { AudioLines, Monitor, Plug } from 'lucide-react';

// LobeHub icons-static-svg 1.107.0, see public/providers/LICENSE.
// Keep provider selection offline. Never load externally supplied image URLs.
const marks = new Map(Object.entries({
  'openai-compatible': 'openai', anthropic: 'claude-color', google: 'gemini-color',
  openrouter: 'openrouter-color', groq: 'groq', mistral: 'mistral-color',
  cohere: 'cohere-color', deepseek: 'deepseek-color', xai: 'grok',
  perplexity: 'perplexity-color', cerebras: 'cerebras-color', ollama: 'ollama',
  'lm-studio': 'lmstudio', 'google-account': 'google-color'
}));

export function ProviderIcon({preset}: {preset: string}) {
  const mark = marks.get(preset);
  const Icon = preset==='system-stt' ? Monitor : preset.startsWith('local-') ? AudioLines : Plug;
  return <span aria-hidden="true" className="inline-grid size-8 shrink-0 place-items-center rounded-lg border border-black/10 bg-white text-zinc-900">
    {mark ? <img src={`/providers/${mark}.svg`} width="20" height="20" alt="" /> : <Icon size={18}/>}
  </span>;
}

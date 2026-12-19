import { isLocalProvider, providersForSelection, type ModelSelection, type ModelSource } from '@/lib/overlay/chat-preferences-core';
import { BUILTIN_PROVIDERS } from '@/lib/overlay/model-catalog';
import type { LocalEngineConfig } from '@/lib/overlay/local-engine-client';
import type { ProviderEntry, ProviderKind } from '@/lib/overlay/provider-types';

export interface Account {
  id: string;
  label: string;
  source: ModelSource;
  models: ProviderEntry[];
}

// Keep the account identity separate from the label. Two API keys can share a name.
export function accountChoices(providers: ProviderEntry[], kind: ProviderKind, configs: LocalEngineConfig[] = []) {
  const configured = providers.map(p => {
    const startable = p.id.startsWith('fluely-local-') && configs.some(config =>
      p.id === 'fluely-local-' + config.kind && config.executable && config.model_path &&
      (config.kind !== 'vision' || config.mmproj_path));
    return startable && !p.enabled ? {...p, enabled:true} : p;
  });
  const accounts = new Map<string, Account>();
  const models = providersForSelection(configured, kind).sort((a,b) => a.rank - b.rank);
  for (const model of models) {
    const source = model.preset === 'system-stt' ? 'system' : isLocalProvider(model) ? 'local' : 'cloud';
    const id = JSON.stringify([source, model.provider_id || model.preset, model.credential_id || model.id]);
    if (!accounts.has(id)) {
      const name = BUILTIN_PROVIDERS.find(item => item.id === model.preset)?.name ||
        model.provider_name || model.provider_id || model.preset;
      const display = model.display_name?.trim();
      const label = display && display !== name ? name + ' · ' + display : name;
      accounts.set(id, {id, label, source, models:[]});
    }
    accounts.get(id)!.models.push(model);
  }
  const names = new Map<string,number>();
  for (const account of accounts.values()) {
    const seen = (names.get(account.label) ?? 0) + 1;
    names.set(account.label, seen);
    if (seen > 1) account.label += ' (' + seen + ')';
  }
  return [...accounts.values()];
}

export function activeModel(providers: ProviderEntry[], kind: ProviderKind, selection?: ModelSelection) {
  return providersForSelection(providers, kind, selection).sort((a,b) => a.rank - b.rank)[0];
}

export function accountForModel(accounts: Account[], modelId?: string | null) {
  return accounts.find(account => account.models.some(model => model.id === modelId));
}

export function preferredModel(account: Account, current?: ProviderEntry) {
  return account.models.find(model => model.id === current?.id) ??
    account.models.find(model => model.model === current?.model) ?? account.models[0];
}

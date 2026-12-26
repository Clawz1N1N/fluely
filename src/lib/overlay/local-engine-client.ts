import { invoke } from '@tauri-apps/api/core';
export type LocalEngineKind = 'brain' | 'stt' | 'vision' | 'gguf-asr';
export interface LocalEngineConfig {
  kind: LocalEngineKind; executable: string; model_path: string; mmproj_path: string;
  port: number; threads: number; context: number; gpu_layers: number; language: string;
}
export interface LocalEngineStatus {
  kind: LocalEngineKind; state: 'stopped' | 'starting' | 'running' | 'error';
  pid: number | null; url: string | null; error: string | null; logs: string[];
}
export type LocalEngineField = 'executable' | 'model_path' | 'mmproj_path';
export interface InstalledLocalModel { model_path: string; mmproj_path: string; name: string }
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export function createLocalEngineClient(call: Invoke = invoke) {
  return {
    configs: () => call<LocalEngineConfig[]>('get_local_engine_configs'),
    status: () => call<LocalEngineStatus[]>('get_local_engine_status'),
    save: (config: LocalEngineConfig) => call<void>('save_local_engine_config', { config }),
    start: async (config: LocalEngineConfig,onProviderChanged?:()=>void) => {
      await call<void>('save_local_engine_config', { config });
      const status=await call<LocalEngineStatus>('start_local_engine', { kind: config.kind });
      onProviderChanged?.();
      return status;
    },
    stop: async (kind: LocalEngineKind,onProviderChanged?:()=>void) => {await call<void>('stop_local_engine', { kind });onProviderChanged?.();},
    test: (kind: LocalEngineKind) => call<string>('test_local_engine', { kind }),
    install: (kind: LocalEngineKind) => call<string>('install_local_engine', { kind }),
    installModel: (kind: LocalEngineKind) => call<InstalledLocalModel>('install_recommended_local_model', { kind }),
    browse: (kind: LocalEngineKind, field: LocalEngineField) => call<string | null>('pick_local_engine_file', { kind, field }),
  };
}
export function nativeMicrophoneWave(payload: string): Blob {
  // A shared drain can contain 30 seconds of 96 kHz mono PCM16 loopback.
  if (payload.length > 8_000_000) throw new Error('Invalid native microphone audio');
  let raw: string;
  try { raw = atob(payload); }
  catch { throw new Error('Invalid native microphone audio'); }
  if (raw.length < 44 || !raw.startsWith('RIFF') || !raw.startsWith('WAVE',8)) {
    throw new Error('Invalid native microphone audio');
  }
  const bytes = new Uint8Array(raw.length);
  for (let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
  return new Blob([bytes], { type: 'audio/wav' });
}

/** Whisper.cpp defaults to a 30 s encoder pass. The short window covers
 * 12.8 s at 50 encoder frames/s, leaving 2.8 s padding for a 10 s clip.
 * Only optimize Fluely's exact mono PCM16 layout. Unknown files keep defaults. */
export async function shortWhisperClip(audio: Blob): Promise<boolean> {
  if (audio.size <= 44 || audio.size > 44 + 10 * 96_000 * 2) return false;
  const header = new DataView(await audio.slice(0,44).arrayBuffer());
  const rate = header.getUint32(24,true);
  return header.getUint32(0) === 0x52494646 && header.getUint32(4,true) === audio.size-8
    && header.getUint32(8) === 0x57415645 && header.getUint32(12) === 0x666d7420
    && header.getUint32(16,true) === 16 && header.getUint16(20,true) === 1
    && header.getUint16(22,true) === 1 && rate >= 8_000 && rate <= 96_000
    && header.getUint32(28,true) === rate*2 && header.getUint16(32,true) === 2
    && header.getUint16(34,true) === 16 && header.getUint32(36) === 0x64617461
    && header.getUint32(40,true) === audio.size-44 && audio.size%2 === 0
    && audio.size-44 <= rate*20;
}
export const localEngineClient = createLocalEngineClient();

import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalEngineClient, nativeMicrophoneWave, shortWhisperClip } from '../src/lib/overlay/local-engine-client.ts';
import { fetchSTT } from '../src/lib/functions/stt.function.ts';
const config={kind:'brain',executable:'C:/Engine/llama-server.exe',model_path:'C:/Models/test.gguf',mmproj_path:'',port:8081,threads:4,context:2048,gpu_layers:0,language:'auto'};
test('starting a local model persists its edited configuration before launching',async()=>{
  const operations=[];
  const client=createLocalEngineClient(async(command,args)=>{operations.push([command,args]);return {state:'running'};});
  const status=await client.start(config);
  assert.equal(status.state,'running');
  assert.deepEqual(operations,[['save_local_engine_config',{config}],['start_local_engine',{kind:'brain'}]]);
});
test('configuration failure prevents launching an old local model',async()=>{
  const operations=[];
  const client=createLocalEngineClient(async(command)=>{operations.push(command);throw new Error('Port already assigned');});
  await assert.rejects(client.start(config),/Port already assigned/);
  assert.deepEqual(operations,['save_local_engine_config']);
});
test('native microphone payload becomes a WAV blob and rejects arbitrary data',async()=>{
  const header=new Uint8Array(44);header.set(new TextEncoder().encode('RIFF'));header.set(new TextEncoder().encode('WAVE'),8);
  const blob=nativeMicrophoneWave(Buffer.from(header).toString('base64'));
  assert.equal(blob.type,'audio/wav');assert.equal(blob.size,44);
  assert.throws(()=>nativeMicrophoneWave(btoa('not a wav')),/Invalid native microphone audio/);
});

function pcm(rate,seconds){
  const bytes=Buffer.alloc(44+2*rate*seconds);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);
  bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(bytes.length-44,40);
  return bytes;
}

test('shared drains accept 30 seconds of playback and bound memory before decoding',async()=>{
  const bytes=pcm(96000,30);
  const audio=nativeMicrophoneWave(bytes.toString('base64'));
  assert.equal(audio.size,bytes.length);
  assert.equal(await shortWhisperClip(audio),false);
  assert.throws(()=>nativeMicrophoneWave('A'.repeat(8_000_004)),/Invalid native microphone audio/);
});

test('only short PCM16 clips for the managed Whisper engine use reduced audio context',async t=>{
  const fields=[];
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    fields.push(options.body.getAll('audio_ctx'));
    return Response.json({text:'test'});
  });
  const send=(bytes,id='fluely-local-stt',url='http://127.0.0.1:8080/inference',extra='')=>fetchSTT({
    provider:{id,curl:`curl --request POST ${url} -F 'file=@{{AUDIO}}' -F 'response_format=json' -F 'language=en' ${extra}`},
    selectedProvider:{provider:id,variables:{}},audio:new Blob([bytes],{type:'audio/wav'}),registryReserved:true
  });
  await send(pcm(16000,1));
  await send(pcm(44100,10));
  await send(pcm(16000,11));
  await send(pcm(48000,1),'user-whisper');
  await send(pcm(48000,1),undefined,'https://example.org/inference');
  await send(pcm(48000,1),undefined,undefined,"-F 'audio_ctx=950'");
  await send(pcm(48000,1).subarray(0,400));
  const malformed=pcm(48000,1);malformed.writeUInt32LE(0,28);await send(malformed);
  assert.deepEqual(fields,[['640'],['640'],[],[],[],['950'],[],[]]);
});

test('engine start and stop notify sibling provider lists only after successful native registry changes',async()=>{
  const operations=[],draft={...config,model_path:'C:/Models/unsaved.gguf'};
  const client=createLocalEngineClient(async command=>{operations.push(command);return {state:'running'};});
  await client.start(draft,()=>operations.push('refresh-providers'));
  await client.stop('brain',()=>operations.push('refresh-providers'));
  assert.deepEqual(operations,['save_local_engine_config','start_local_engine','refresh-providers','stop_local_engine','refresh-providers']);
  assert.equal(draft.model_path,'C:/Models/unsaved.gguf');
  let refreshes=0;
  const failed=createLocalEngineClient(async()=>{throw new Error('Native failure');});
  await assert.rejects(failed.start(draft,()=>refreshes++),/Native failure/);
  assert.equal(refreshes,0);
});

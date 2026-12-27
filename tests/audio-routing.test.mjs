import test from 'node:test';
import assert from 'node:assert/strict';
import {audioRoute,subscriptionReply} from '../src/lib/overlay/audio-routing.ts';
const prefs={use_chatgpt_subscription:true}, models=[{id:'a',supports_audio:true,is_default:true},{id:'b',supports_audio:false}];
const controller=()=>new AbortController();
const text=[{channel:'[mic]',text:'one'},{channel:'[system]',text:'two'}];
test('only an advertised subscription model can receive raw audio',()=>{
  assert.deepEqual(audioRoute(prefs,models,true),{stt:true,mode:'hybrid',requested:'hybrid',target:'chatgpt:'});
  assert.equal(audioRoute(prefs,models,false).mode,'direct');
  assert.equal(audioRoute({...prefs,codex_model:'b'},models,true).mode,'classic');
  assert.equal(audioRoute({...prefs,codex_model:'a',audio_mode:'classic'},models,true).target,'');
  assert.equal(audioRoute({},models,true).mode,'classic');
  assert.equal(audioRoute(prefs,[],true).mode,'classic');
  assert.equal(audioRoute({use_google_subscription:true,agy_model:'a',audio_mode:'direct'},models,true).target,'google:a');
});
test('first-chunk timeout cancels native work before a single transcript retry',async()=>{
  const events=[];
  const stream=subscriptionReply(controller().signal,async(backup,receive,id)=>{
    if(!backup){events.push(id);return new Promise(()=>{});}
    assert.deepEqual(backup,text);events.push('retry');receive('OK');return 'OK!';
  },async id=>{assert.equal(events[0],id);events.push('cancel');},async()=>text,15);
  assert.deepEqual(await Array.fromAsync(stream),[{fallback:true},'OK','!']);
  assert.deepEqual(events.slice(1),['cancel','retry']);
});
test('rejecting audio gets one retry, never a retry of the retry or empty speech',async()=>{
  for(const data of [text,[],[...text,{channel:'[mic]',text:' '}]]){
    let attempts=0;
    const stream=subscriptionReply(controller().signal,async()=>{attempts++;throw Error('rejected');},async()=>{},async()=>data);
    await assert.rejects(Array.fromAsync(stream),/rejected/);
    assert.equal(attempts,data===text?2:1);
  }
});
test('abort, direct mode and partial output never trigger a duplicate reply',async()=>{
  for(const mode of ['cancel','direct','partial']){
    const abort=controller();let count=0,cancelled=0;
    const stream=subscriptionReply(abort.signal,async(_,receive)=>{
      count++;
      if(mode==='cancel')abort.abort();
      if(mode==='partial')receive('part');
      throw Error('stopped');
    },async()=>{cancelled++;},mode==='direct'?undefined:async()=>text);
    await assert.rejects(Array.fromAsync(stream));
    assert.equal(count,1);assert.equal(cancelled,Number(mode==='cancel'));
  }
});

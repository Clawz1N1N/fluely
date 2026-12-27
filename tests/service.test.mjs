import test from 'node:test';
import assert from 'node:assert/strict';
import { ServiceController, companionState } from '../src/lib/overlay/service-controller.ts';
import { INITIAL_SERVICE_STATE } from '../src/lib/overlay/contracts.ts';
import { t } from '../src/lib/i18n/index.ts';

function fixture() {
  const handlers=new Map(),calls=[],events=[];
  const ports={listen:async(name,callback)=>{handlers.set(name,callback);return()=>handlers.delete(name);},
    emit:async(name,payload)=>events.push({name,payload}),invoke:async(name,args)=>{calls.push({name,args});if(name==='get_shell_settings')return INITIAL_SERVICE_STATE.shell;if(name==='get_capture_settings')return{system_audio:true,microphone:false};if(name==='get_tts_settings')return{enabled:false,rate:1};},
    status:async()=>({neutral:false,nextAllowedAt:null,currentProviderId:null,providers:[{id:'brain',model:'test'}]}),
    answer:async function*(batch){calls.push({name:'answer',args:batch});yield '<main>Відповідь</main><side>Додатково</side><speak>Пояснення.</speak>';},
    transcribe:async()=> 'Почуте', initialize:async()=>{}, speech:{update:()=>{},stop:()=>{},pause:()=>{},seek:()=>{},toggle:async()=>{}}};
  return{controller:new ServiceController(ports),handlers,calls,events};
}
for(const mode of ['direct','hybrid'])test(mode+' stages audio before STT completes and never resends the finished transcript',async()=>{
  const {controller:c,calls}=fixture(),original=c.ports.invoke;
  const route={mode,requested:mode,target:'google:a',stt:true};
  c.ports.captureCapabilities=()=>({screen:true,audio:true,route});
  const gate=Promise.withResolvers();
  let started=0;
  c.ports.transcribe=()=>{started++;return gate.promise;};
  c.ports.invoke=async(name,args)=>{
    if(name==='continuous_add_audio')return 'wav-1';
    return original(name,args);
  };
  await c.start();
  try{
    await c.action({id:'listen',action:'listen',source:'test'});
    await c.audio(new Blob(['wav']),'[system]');
    assert.equal(started,Number(mode==='hybrid'));
    assert.equal(calls.filter(a=>a.name==='continuous_set_audio_pending').at(-1).args.pending,false);
    await c.batch({request_id:13,audio:[{id:'wav-1',channel:'[system]',data:'d2F2'}],frames:[],questions:['What?'],transcript:[]});
    const sent=calls.find(a=>a.name==='answer').args;
    assert.equal(sent.audioTarget,'google:a');
    assert.equal(c.snapshot.lastSent.system,1);
    gate.resolve('Hello');
    if(mode==='hybrid'){
      assert.deepEqual(await sent.fallback(),[{channel:'[system]',text:'Hello'}]);
      assert.match(c.snapshot.history[0].content,/Hello/);
    }else assert.equal(sent.fallback,undefined);
    assert.equal(calls.filter(a=>a.name==='continuous_add_transcript').length,0);
    await c.batch({...sent,request_id:14});
    assert.equal(calls.filter(a=>a.name==='answer').length,1);
  }finally{gate.resolve('');await c.stop();}
});
test('an explicitly enabled screen request captures once and applies the returned mark',async()=>{
  const f=fixture();
  const original=f.controller.ports.invoke;
  let rounds=0,captures=0;
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='capture_for_answer'){captures++;return [{monitor:'42',jpeg_base64:'/9j/',width:1920,height:1080}];}
    return original(name,args);
  };
  f.controller.ports.answer=async function*(batch){
    rounds++;
    if(!batch.frames.length){yield '<fluely-capture/>';return;}
    yield '<main>Visible equation</main><fluely-screen>[{"op":"upsert","id":"note","monitor":"42","kind":"note","x":100,"y":100,"width":250,"height":120,"text":"$x^2$"}]</fluely-screen>';
  };
  await f.controller.start();
  try{
    assert.equal(f.controller.snapshot.screenMarksEnabled,true);
    assert.equal(f.controller.snapshot.allowScreenCapture,false);
    await f.controller.action({id:'capture-mode',action:'allow_screen_capture',source:'answer'});
    await f.controller.batch({request_id:321,frames:[],transcript:[],questions:['Label the equation']});
    assert.equal(captures,1);assert.equal(rounds,2);
    assert.equal(f.calls.find(call=>call.name==='set_screen_marks')?.args.marks[0].text,'$x^2$');
    assert.equal(f.controller.snapshot.main,'Visible equation');
    assert.equal(f.calls.filter(call=>call.name==='present_answer_window').length,0);
  }finally{await f.controller.stop();}
});

test('an audio-only batch cannot request an on-demand screen capture',async()=>{
  const f=fixture();
  f.controller.ports.answer=async function*(){yield '<fluely-capture/>';};
  await f.controller.start();
  try{
    await f.controller.action({id:'capture-mode',action:'allow_screen_capture',source:'answer'});
    await f.controller.batch({request_id:322,frames:[],transcript:[{channel:'[system]',text:'Get a screenshot'}],questions:[]});
    assert.equal(f.calls.filter(call=>call.name==='capture_for_answer').length,0);
  }finally{await f.controller.stop();}
});

test('native model changes refresh per-model quota status without waiting for hidden polling timers',async()=>{
  const f=fixture();let status={neutral:true,nextAllowedAt:null,currentProviderId:null,providers:[]};
  f.controller.ports.status=async()=>status;
  await f.controller.start();
  try{
    status={neutral:false,nextAllowedAt:null,currentProviderId:'model',providers:[{id:'model',model:'Chosen model',used:{per_second:1,per_minute:2,per_hour:3,per_day:4},limit_per_minute:10}]};
    f.handlers.get('providers-status')({});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.controller.snapshot.neutral,false);assert.equal(f.controller.snapshot.currentModel,'Chosen model');
    assert.equal(f.controller.snapshot.requestCounts.per_minute,2);assert.equal(f.controller.snapshot.requestLimits.per_minute,10);
    assert.ok(f.events.some(event=>event.name==='service-state'&&event.payload.currentModel==='Chosen model'));
  }finally{await f.controller.stop();}
});
test('controller restarts after effect cleanup with live listeners and a fresh request signal',async()=>{
  const f=fixture();let signal;
  f.controller.ports.answer=async function*(_batch,_history,value){signal=value;yield '<main>Restarted</main>';};
  await f.controller.start();await f.controller.stop();await f.controller.start();
  try{
    assert.ok(f.handlers.has('shell-action'));
    await f.controller.action({id:'restarted-gear',action:'settings',source:'test'});
    assert.equal(f.calls.filter(c=>c.name==='open_dashboard').length,1);
    await f.controller.batch({request_id:444,frames:[],transcript:[],questions:['Q']});
    assert.equal(signal?.aborted,false);assert.equal(f.controller.snapshot.main,'Restarted');
  }finally{await f.controller.stop();}
});
test('a failed settings initialization can be retried after the settings are repaired',async()=>{
  const f=fixture();const invoke=f.controller.ports.invoke;let fail=true;
  f.controller.ports.invoke=async(name,args)=>{if(name==='get_capture_settings'&&fail)throw Error('Temporary settings failure');return invoke(name,args);};
  await f.controller.start();assert.equal(f.controller.snapshot.ready,false);fail=false;
  await f.controller.start();
  try{assert.equal(f.controller.snapshot.ready,true);await f.controller.action({id:'repaired-listen',action:'listen',source:'test'});assert.equal(f.controller.snapshot.listening,true);}
  finally{await f.controller.stop();}
});
test('a replacement service adopts the native audio epoch before accepting transcripts',async()=>{
  const f=fixture();const invoke=f.controller.ports.invoke;
  f.controller.ports.invoke=async(name,args)=>name==='set_sleep_mode'?'native-replacement-epoch':invoke(name,args);
  await f.controller.start();
  try{
    await f.controller.action({id:'new-listen',action:'listen',source:'test'});
    await f.controller.audio(new Blob(['wav']),'[system]');
    assert.equal(f.calls.find(c=>c.name==='continuous_add_transcript').args.expectedEpoch,'native-replacement-epoch');
  }finally{await f.controller.stop();}
});
test('failed initialization recovers automatically after settings become available',async context=>{
  context.mock.timers.enable({apis:['setTimeout']});
  const f=fixture();const invoke=f.controller.ports.invoke;let fail=true;
  f.controller.ports.invoke=async(name,args)=>{if(name==='get_capture_settings'&&fail)throw Error('Settings temporarily unavailable');return invoke(name,args);};
  try{
    await f.controller.start();assert.equal(f.controller.snapshot.ready,false);fail=false;
    context.mock.timers.tick(3000);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.controller.snapshot.ready,true);assert.equal(f.controller.snapshot.error,null);
  }finally{await f.controller.stop();context.mock.timers.reset();}
});
test('effect cleanup during listener registration cannot stop the replacement lifecycle',async()=>{
  const f=fixture();const listen=f.controller.ports.listen;let release,first=true,initialized=0;
  f.controller.ports.initialize=async()=>{initialized++;};
  f.controller.ports.listen=async(name,handler)=>{
    if(name==='shell-action'&&first){first=false;await new Promise(resolve=>release=resolve);}
    return listen(name,handler);
  };
  const starting=f.controller.start();await new Promise(resolve=>setImmediate(resolve));
  const stopping=f.controller.stop();const replacement=f.controller.start();release();
  await Promise.all([starting,stopping,replacement]);
  try{
    assert.equal(initialized,1);assert.ok(f.handlers.has('shell-action'));assert.equal(f.controller.snapshot.ready,true);
    await f.controller.action({id:'after-registration-race',action:'settings',source:'test'});
    assert.equal(f.calls.filter(c=>c.name==='open_dashboard').length,1);
  }finally{await f.controller.stop();}
});
test('Settings bypasses an unfinished capture action so the user can recover',async()=>{
  const f=fixture();const invoke=f.controller.ports.invoke;let release,startCapture;
  const started=new Promise(resolve=>startCapture=resolve);
  f.controller.ports.invoke=async(name,args)=>{if(name==='start_system_audio_capture'){startCapture();await new Promise(resolve=>release=resolve);}return invoke(name,args);};
  await f.controller.start();const listening=f.controller.action({id:'slow-listen',action:'listen',source:'test'});await started;
  try{
    const gear=f.controller.action({id:'recovery-gear',action:'settings',source:'test'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.calls.filter(c=>c.name==='open_dashboard').length,1);
    release();await Promise.all([listening,gear]);
  }finally{release?.();await listening;await f.controller.stop();}
});
test('sole executor deduplicates action and batch IDs and parses panels without chunk IPC',async()=>{
  const f=fixture();await f.controller.start();
  const action={id:'same',action:'ask',source:'answer',question:'Питання'};
  await f.controller.action(action);await f.controller.action(action);
  assert.equal(f.calls.filter(c=>c.name==='continuous_add_question').length,1);
  const batch={request_id:1,frames:[],transcript:[],questions:['Питання']};
  await f.controller.batch(batch);await f.controller.batch(batch);
  assert.equal(f.calls.filter(c=>c.name==='answer').length,1);
  assert.equal(f.controller.snapshot.main,'Відповідь');assert.equal(f.controller.snapshot.side,'Додатково');
  assert.equal(f.calls.filter(c=>c.name==='continuous_request_done').length,1);
  assert.ok(!f.calls.some(c=>c.name==='parse_structured'));
  await f.controller.stop();assert.equal(f.handlers.size,0);
});
test('system transcript uses counted STT barrier before flushing one combined batch',async()=>{
  const f=fixture();await f.controller.start();await f.controller.action({id:'listen',action:'listen',source:'strip'});
  await f.controller.audio(new Blob(['wav']),'[system]');
  const relevant=f.calls.filter(c=>['continuous_set_audio_pending','continuous_add_transcript','flush_continuous'].includes(c.name));
  assert.deepEqual(relevant.map(c=>[c.name,c.args]),[
    ['continuous_set_audio_pending',{pending:true}],['continuous_add_transcript',{channel:'[system]',text:'Почуте',expectedEpoch:'0'}],
    ['continuous_set_audio_pending',{pending:false}],['flush_continuous',undefined],
  ]);
  await f.controller.stop();
});
test('failed batch still acknowledges its exact ID and exposes a visible error',async()=>{
  const f=fixture();f.controller.ports.answer=async function*(){throw Error('Помилка');};
  await f.controller.start();await f.controller.batch({request_id:7,frames:[],transcript:[],questions:['Q']});
  assert.equal(f.controller.snapshot.error,t('Помилка'));
  assert.deepEqual(f.calls.find(c=>c.name==='continuous_request_done').args,{requestId:7});
  await f.controller.stop();
});

test('native answer visibility is authoritative and opening chat never toggles it closed',async()=>{
  const f=fixture();await f.controller.start();
  try {
    assert.ok(f.handlers.has('answer-visibility-changed'));
    f.handlers.get('answer-visibility-changed')(true);
    assert.equal(f.controller.snapshot.answerVisible,true);
    f.handlers.get('answer-visibility-changed')(false);
    assert.equal(f.controller.snapshot.answerVisible,false);
    await f.controller.action({id:'chat',action:'chat',source:'shortcut'});
    assert.equal(f.calls.filter(c=>c.name==='show_answer_window').length,1);
    assert.equal(f.calls.filter(c=>c.name==='toggle_answer_window').length,0);
  } finally { await f.controller.stop(); }
});

test('changing TTS settings applies the complete live configuration',async()=>{
  const f=fixture();const configured=[];
  f.controller.ports.speech.configure=settings=>configured.push(settings);
  await f.controller.start();
  try {
    assert.ok(f.handlers.has('tts-settings-changed'));
    const settings={enabled:true,rate:1.5,voice:'ukrainian',language:'uk-UA',backend:'system',stream:false};
    f.handlers.get('tts-settings-changed')(settings);
    assert.deepEqual(configured,[settings]);
    assert.equal(f.controller.snapshot.tts.rate,1.5);
  } finally { await f.controller.stop(); }
});

test('answer toggle never reverses an authoritative native visibility event',async()=>{
  const f=fixture();const original=f.controller.ports.invoke;
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='toggle_answer_window'){f.handlers.get('answer-visibility-changed')(true);return true;}
    return original(name,args);
  };
  await f.controller.start();try{
    await f.controller.action({id:'answer',action:'answer',source:'button'});
    assert.equal(f.controller.snapshot.answerVisible,true);
  }finally{await f.controller.stop();}
});
test('disabling system capture live stops the actual active stream',async()=>{
  const f=fixture();await f.controller.start();
  try {
    await f.controller.action({id:'listen-on',action:'listen',source:'button'});
    const original=f.controller.ports.invoke;
    f.controller.ports.invoke=async(name,args)=>name==='get_capture_settings'?{system_audio:false,microphone:true}:original(name,args);
    await f.controller.refreshStatus();
    assert.ok(f.calls.some(call=>call.name==='stop_system_audio_capture'));
  }finally{await f.controller.stop();}
});

test('speech errors do not turn a successful AI batch into a failed chat result',async()=>{
  const f=fixture();f.controller.ports.speech.update=()=>f.controller.setError(new Error('TTS unavailable'));
  await f.controller.start();try {
    await f.controller.batch({request_id:11,frames:[],transcript:[],questions:['Q'],client_ids:['client']});
    assert.equal(f.controller.snapshot.main,'Відповідь');
    assert.equal(f.controller.snapshot.requestError,null);
    assert.equal(f.controller.snapshot.error,'TTS unavailable');
  }finally{await f.controller.stop();}
});

test('native microphone opens only after Listen and delivers WAV through the mic channel',async()=>{
  const f=fixture();const original=f.controller.ports.invoke;
  f.controller.ports.invoke=async(name,args)=>name==='get_capture_settings'?{system_audio:false,microphone:true}:original(name,args);
  await f.controller.start();
  try{
    assert.equal(f.calls.filter(c=>c.name==='start_microphone').length,0);
    await f.controller.action({id:'mic-on',action:'listen',source:'button'});
    assert.equal(f.calls.filter(c=>c.name==='start_microphone').length,1);
    assert.ok(f.handlers.has('microphone-input'));
    const header=new Uint8Array(44);header.set(new TextEncoder().encode('RIFF'));header.set(new TextEncoder().encode('WAVE'),8);
    await f.handlers.get('microphone-input')(Buffer.from(header).toString('base64'));
    assert.ok(f.calls.some(c=>c.name==='continuous_add_transcript'&&c.args.channel==='[mic]'));
    await f.controller.action({id:'mic-off',action:'listen',source:'button'});
    assert.equal(f.calls.filter(c=>c.name==='stop_microphone').length,1);
  }finally{await f.controller.stop();}
});
test('disabling microphone capture live closes native input and shutdown never reopens it',async()=>{
  const f=fixture();let enabled=true;const original=f.controller.ports.invoke;
  f.controller.ports.invoke=async(name,args)=>name==='get_capture_settings'?{system_audio:false,microphone:enabled}:original(name,args);
  await f.controller.start();
  try{
    await f.controller.action({id:'mic-on',action:'listen',source:'button'});enabled=false;
    await f.controller.refreshStatus();
    assert.equal(f.calls.filter(c=>c.name==='stop_microphone').length,1);
    await f.controller.stop();enabled=true;await f.controller.refreshStatus();
    assert.equal(f.calls.filter(c=>c.name==='start_microphone').length,1);
  }finally{await f.controller.stop();}
});
test('native microphone failure rolls back Listen and closes an already started system capture',async()=>{
  const f=fixture();const original=f.controller.ports.invoke;
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='get_capture_settings')return{system_audio:true,microphone:true};
    if(name==='start_microphone')throw new Error('Native microphone unavailable');
    return original(name,args);
  };
  await f.controller.start();try{
    await f.controller.action({id:'bad-mic',action:'listen',source:'button'});
    assert.equal(f.controller.snapshot.listening,false);
    assert.match(f.controller.snapshot.error,/Native microphone unavailable/);
    assert.ok(f.calls.some(c=>c.name==='stop_system_audio_capture'));
  }finally{await f.controller.stop();}
});
test('Screen vision upgrades an older manual profile to interval capture before starting',async()=>{
  const f=fixture();const original=f.controller.ports.invoke;
  const capture={mode:'manual',interval:5,monitor:'primary',microphone:false,system_audio:false};
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='get_capture_settings')return{...capture};
    if(name==='update_capture_settings')Object.assign(capture,args.settings);
    return original(name,args);
  };
  await f.controller.start();try{
    await f.controller.action({id:'vision-on',action:'continuous',source:'button'});
    const settings=f.calls.findIndex(c=>c.name==='update_capture_settings');
    const start=f.calls.findIndex(c=>c.name==='start_continuous');
    assert.ok(settings>=0&&settings<start);assert.equal(capture.mode,'interval');
  }finally{await f.controller.stop();}
});
test('stopping Listen transcribes the final owned native speech segment exactly once',async()=>{
  const f=fixture();const original=f.controller.ports.invoke;
  const header=new Uint8Array(44);header.set(new TextEncoder().encode('RIFF'));header.set(new TextEncoder().encode('WAVE'),8);
  const finalAudio=Buffer.from(header).toString('base64');
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='get_capture_settings')return{system_audio:false,microphone:true};
    if(name==='stop_microphone'){
      assert.equal(f.controller.snapshot.listening,false);
      await f.handlers.get('microphone-input')?.(finalAudio);
    }
    return original(name,args);
  };
  await f.controller.start();try{
    await f.controller.action({id:'final-on',action:'listen',source:'button'});
    await f.controller.action({id:'final-off',action:'listen',source:'button'});
    assert.equal(f.calls.filter(c=>c.name==='continuous_add_transcript'&&c.args.channel==='[mic]').length,1);
    await f.handlers.get('microphone-input')(finalAudio);
    assert.equal(f.calls.filter(c=>c.name==='continuous_add_transcript'&&c.args.channel==='[mic]').length,1);
  }finally{await f.controller.stop();}
});

test('only the answer window receives the archive, compatibility clients receive only completed answers',async()=>{
  const f=fixture();let answer;f.controller.ports.emitAnswer=async state=>{answer=state;};
  await f.controller.start();
  try {
    const state=f.controller.snapshot;
    state.history=Array.from({length:100},()=>({role:'user',content:'private document '.repeat(100)}));
    state.session={id:'secret',events:[{text:'sensitive transcript'}]};
    state.main='final response';state.busy=true;state.clientIds=['customer'];
    await f.controller.publish(true);
    const other=f.events.at(-1).payload;
    assert.equal(answer.history.length,100);
    assert.equal(answer.session.id,'secret');
    assert.equal(other.session,null);assert.deepEqual(other.history,[]);assert.equal(other.main,'');
    assert.ok(JSON.stringify(other).length<JSON.stringify(answer).length/50);
    state.busy=false;assert.equal(companionState(state).main,'final response');
    state.clientIds=[];assert.equal(companionState(state).main,'');
  } finally {await f.controller.stop();}
});

test('subscriptions do not inherit an API provider pause or usage count',async()=>{
  const f=fixture();
  f.controller.ports.status=async()=>({neutral:true,nextAllowedAt:5000,providers:[],globalUsed:{per_day:30}});
  f.controller.ports.captureCapabilities=()=>({screen:false,audio:true,subscription:'Codex'});
  await f.controller.start();
  try{
    assert.equal(f.controller.snapshot.currentModel,'Codex');assert.equal(f.controller.snapshot.neutral,false);
    assert.equal(f.controller.snapshot.nextAllowedAt,null);assert.equal(f.controller.snapshot.requestCounts.per_day,0);
  }finally{await f.controller.stop();}
});

function recordingFixture(){
  const f=fixture(),capture={microphone:true,system_audio:true,mode:'interval',interval:5};
  const invoke=f.controller.ports.invoke;
  const capabilities={screen:true,audio:true};
  f.controller.ports.captureCapabilities=()=>capabilities;
  f.controller.ports.invoke=async(name,args)=>{
    if(name==='get_capture_settings')return {...capture};
    return invoke(name,args);
  };
  let id=0;
  const act=action=>f.controller.action({action,id:'capture-'+(++id),source:'answer'});
  return {...f,act,capture,capabilities};
}
test('single-channel start never opens the other device, force drains all selected inputs together',async()=>{
  const {controller:c,act,calls,capture}=recordingFixture();await c.start();
  try{
    await act('toggle_mic');
    assert.equal(c.snapshot.micActive,true);assert.equal(c.snapshot.systemActive,false);
    assert.equal(c.snapshot.captureInterval,5);
    assert.deepEqual(calls.find(call=>call.name==='start_microphone').args,{deviceId:null,segmented:true,earlyEndpoint:true});
    assert.ok(!calls.some(call=>call.name==='start_system_audio_capture'));
    await act('toggle_system');await act('send_system');
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls.filter(call=>call.name==='flush_audio_segment').map(call=>call.args.channel),['[mic]','[system]']);
    assert.equal(c.snapshot.systemActive,true);
    await act('toggle_mic');assert.equal(c.snapshot.micActive,false);assert.equal(c.snapshot.systemActive,true);
    capture.interval=9;await c.refreshStatus();assert.equal(c.snapshot.captureInterval,9);
    await act('send_transcript');assert.equal(calls.filter(call=>call.name==='flush_audio_segment').length,3);
  }finally{await c.stop();}
});
test('muting a channel aborts late recognition, retains the other channel and releases both barriers',async()=>{
  const {controller:c,act,calls}=recordingFixture();let release,started;
  const ready=new Promise(resolve=>started=resolve);
  c.ports.transcribe=async(blob,signal)=>{
    const message=await blob.text();
    if(message==='mic'){started(signal);await new Promise(resolve=>release=resolve);}
    return message;
  };
  await c.start();
  try{
    await act('continuous');assert.equal(c.snapshot.screenActive,true);
    const first=c.audio(new Blob(['mic']),'[mic]');const signal=await ready;
    assert.equal(c.snapshot.micTranscribing,true);assert.equal(c.snapshot.systemTranscribing,false);
    await c.audio(new Blob(['system']),'[system]');
    await act('toggle_mic');assert.ok(signal.aborted);release();await first;
    await c.audio(new Blob(['late']),'[mic]');
    assert.equal(c.snapshot.systemActive,true);assert.equal(c.snapshot.screenActive,true);
    assert.deepEqual(calls.filter(call=>call.name==='continuous_add_transcript').map(call=>call.args.text),['system']);
    assert.deepEqual(calls.filter(call=>call.name==='continuous_set_audio_pending').map(call=>call.args.pending),[true,true,false,false]);
    assert.ok(calls.some(call=>call.name==='discard_capture_channel'&&call.args.channel==='[mic]'));
    await act('toggle_screen');assert.equal(c.snapshot.screenActive,false);assert.equal(c.snapshot.systemActive,true);
  }finally{release?.();await c.stop();}
});
test('a change to text-only brain disables automatic and manual screenshots without disabling STT',async()=>{
  const {controller:c,act,calls,capabilities}=recordingFixture();await c.start();
  try{
    await act('continuous');await act('allow_screen_capture');
    capabilities.screen=false;await c.refreshStatus();
    assert.equal(c.snapshot.screenActive,false);assert.equal(c.snapshot.allowScreenCapture,false);
    assert.equal(c.snapshot.screenSupported,false);assert.equal(c.snapshot.micActive,true);
    for(const action of ['screenshot','send_screen','toggle_screen','allow_screen_capture']){
      await act(action);assert.equal(c.snapshot.error,t('This model does not support images.'));
    }
    assert.ok(!calls.some(call=>['capture_now','send_screen_context','capture_for_answer'].includes(call.name)));
    await act('continuous');await act('continuous');assert.equal(c.snapshot.systemActive,true);
    assert.equal(calls.filter(call=>call.name==='start_continuous').length,1);
  }finally{await c.stop();}
});
test('dispatch activity distinguishes mic, playback, screen and attached files',async()=>{
  const {controller:c}=recordingFixture();await c.start();
  try{
    await c.batch({request_id:55,frames:[{monitor:'1'},{monitor:'attachment'}],questions:[],transcript:[{channel:'[mic]',text:'one'},{channel:'[system]',text:'two'}]});
    const {at,...counts}=c.snapshot.lastSent;assert.ok(at>0);
    assert.deepEqual(counts,{requestId:'55',frames:1,mic:1,system:1});
  }finally{await c.stop();}
});

test('one deadline joins an early phrase, both active tails and the screen exactly once',async()=>{
  const {controller:c,act,calls,handlers}=recordingFixture();
  let resume;
  const queued=new Promise(done=>resume=done);
  const invoke=c.ports.invoke;
  c.ports.invoke=async(name,args)=>{
    const result=await invoke(name,args);
    if(name!=='flush_audio_segment')return result;
    assert.equal(args.take,true);
    const bytes=Buffer.alloc(45);bytes.write('RIFF');bytes.write('WAVE',8);
    bytes[44]=args.channel==='[mic]'?1:2;
    return bytes.toString('base64');
  };
  c.ports.transcribe=async blob=>{
    if(blob.size===1)return 'early';
    const mic=new Uint8Array(await blob.arrayBuffer())[44]===1;
    if(mic)await queued;
    return mic?'mic':'playback';
  };
  await c.start();
  try{
    await act('toggle_mic');
    const deadline=c.snapshot.nextSendAt;
    assert.ok(deadline>Date.now()+4000);
    await act('toggle_system');await act('toggle_screen');
    assert.equal(c.snapshot.nextSendAt,deadline);
    await c.audio(new Blob(['a']),'[mic]');
    assert.ok(!calls.some(item=>item.name==='flush_continuous'));
    handlers.get('capture-tick')(deadline);
    handlers.get('capture-tick')(deadline);
    await new Promise(done=>setImmediate(done));
    assert.equal(calls.filter(item=>item.name==='stage_screen_frame').length,1);
    assert.equal(c.snapshot.sendingBatch,true);
    assert.equal(calls.filter(item=>item.name==='flush_continuous').length,0);
    resume();await new Promise(done=>setImmediate(done));
    assert.equal(c.snapshot.sendingBatch,false);
    assert.deepEqual(calls.filter(item=>item.name==='continuous_add_transcript').map(item=>item.args.text),['early','playback','mic']);
    assert.deepEqual(calls.filter(item=>item.name==='flush_continuous').map(item=>item.args),[{combined:true}]);
    await act('toggle_screen');await act('toggle_mic');await act('toggle_system');
    assert.equal(c.snapshot.nextSendAt,null);
  }finally{resume();await c.stop();}
});

test('after speech drains the selected sources before the maximum wait and never opens a muted mic',async()=>{
  const {controller:c,act,calls,capture}=recordingFixture();
  capture.mode='after_speech';capture.max_wait_secs=15;
  await c.start();
  try{
    await act('toggle_system');await act('toggle_screen');
    assert.ok(c.snapshot.nextSendAt>Date.now()+14000);
    await c.audio(new Blob(['phrase']),'[system]');
    await new Promise(done=>setImmediate(done));
    assert.deepEqual(calls.filter(x=>x.name==='flush_audio_segment').map(x=>x.args.channel),['[system]']);
    assert.equal(calls.filter(x=>x.name==='stage_screen_frame').length,1);
    assert.equal(calls.filter(x=>x.name==='flush_continuous').length,1);
  }finally{await c.stop();}
});

test('speech continuing during slower recognition stays in order and triggers another early send',async()=>{
  const {controller:c,act,calls,capture}=recordingFixture();
  capture.mode='after_speech';capture.max_wait_secs=30;
  await c.start();
  try{
    await act('toggle_mic');
    const phrases=Array.from({length:10},(_,i)=>'speech '+i);
    c.ports.transcribe=async blob=>{await new Promise(r=>setImmediate(r));return blob.text()};
    await Promise.all(phrases.map(text=>c.audio(new Blob([text]),'[mic]')));
    await new Promise(r=>setImmediate(r));
    assert.deepEqual(calls.filter(x=>x.name==='continuous_add_transcript').map(x=>x.args.text),phrases);
    assert.ok(calls.filter(x=>x.name==='flush_continuous').length>=2);
  }finally{await c.stop();}
});

test('captions stream without exposing split drawing commands or granting screen access',async()=>{
  const {controller:c,act,calls}=recordingFixture();
  await c.start();
  try{
    await act('screen_text');
    c.ports.answer=async function*(input){
      assert.match(input.screenInstructions,/fluely-screen/);
      assert.doesNotMatch(input.screenInstructions,/fluely-capture/);
      yield '<main>Latest</main><flue';
      await c.publish(true);
      assert.equal(c.snapshot.main,'Latest');
      yield 'ly-screen>[{"op":"upsert","kind":"note","monitor":"primary","text":"$x$","id":"a","x":50,"y":70,"width":120,"height":150}]</fluely-screen>';
    };
    await c.batch({request_id:351,questions:['Solve'],frames:[],transcript:[]});
    assert.equal(c.snapshot.main,'Latest');
    assert.ok(!calls.some(x=>x.name==='capture_for_answer'||x.name==='present_answer_window'));
    assert.ok(calls.some(x=>x.name==='set_screen_hud'&&x.args.hud?.main==='Latest'));
    await act('screen_marks');
    assert.equal(c.snapshot.screenTextEnabled,true);
    await act('screen_text');
    assert.equal(calls.filter(x=>x.name==='set_screen_hud').at(-1).args.hud,null);
  }finally{await c.stop();}
});

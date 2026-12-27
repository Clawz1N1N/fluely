import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {accountChoices, accountForModel, activeModel, preferredModel} from '../src/components/Shell/chat-selector.ts';
import {AudioRouteStatus, SendActivity, TranscriptStreams} from '../src/components/Shell/ChatPanels.tsx';
import {INITIAL_SERVICE_STATE} from '../src/lib/overlay/contracts.ts';
import {setLanguage} from '../src/lib/i18n/index.ts';

function model(id,credential_id,rank,name,extra={}) {
  return {id,credential_id,rank,model:name,display_name:'Work',preset:'openai-compatible',
    base_url:'https://example.com',kind:'brain',enabled:true,supports_images:true,...extra};
}
const entries=[
  model('a2','first',2,'quick'),model('a1','first',1,'deep'),
  model('b2','second',4,'deep'),model('b1','second',3,'quick'),
  model('c','third',0,'disabled',{enabled:false}),model('d','first',0,'audio',{kind:'stt'}),
];

test('account choices preserve identity across duplicate display names and filter disabled or unrelated entries',()=>{
  const accounts=accountChoices(entries,'brain');
  assert.equal(accounts.length,2);
  assert.deepEqual(accounts.map(a=>a.models.map(m=>m.id)),[['a1','a2'],['b1','b2']]);
  assert.notEqual(accounts[0].label,accounts[1].label);
  assert.ok(accounts.every(a=>!a.label.includes('first')&&!a.label.includes('second')));
  assert.equal(accountForModel(accounts,'b2'),accounts[1]);
  assert.equal(accountForModel(accounts,'c'),undefined);
});

test('auto uses the highest-priority enabled model and switching accounts retains the same model when available',()=>{
  const current=activeModel(entries,'brain',{source:'auto',provider_id:null});
  const accounts=accountChoices(entries,'brain');
  assert.equal(current.id,'a1');
  assert.equal(preferredModel(accounts[1]).id,'b1');
  assert.equal(preferredModel(accounts[1],current).id,'b2');
  assert.equal(activeModel(entries,'brain',{source:'cloud',provider_id:'a2'}).id,'a2');
  assert.equal(activeModel(entries,'brain',{source:'cloud',provider_id:'c'}),undefined);
});

test('only configured local engines can be selected while stopped, without enabling them in the registry',()=>{
  const local=model('fluely-local-brain','local',0,'offline',{enabled:false});
  assert.deepEqual(accountChoices([local],'brain'),[]);
  const [account]=accountChoices([local],'brain',[{kind:'brain',executable:'server',model_path:'model'}]);
  assert.equal(account.source,'local');
  assert.equal(account.models[0].id,local.id);
  assert.equal(local.enabled,false);
  assert.equal(activeModel([local],'brain'),undefined);
});

function streams(changes){
  setLanguage('en');
  return renderToStaticMarkup(React.createElement(TranscriptStreams,{
    snapshot:{...INITIAL_SERVICE_STATE,...changes},interactive:true,canSend:true,canRecord:true,
  }));
}
test('each audio channel has its own send state, and image-incompatible models disable both screen actions',()=>{
  const html=streams({micActive:true,systemActive:true,systemTranscribing:true});
  assert.match(html,/Microphone · Send selected sources now · Text is being recorded/);
  assert.match(html,/System audio · Send selected sources now · Text is being transcribed/);
  const screen=html.match(/<section[^>]+aria-label="Screen">[\s\S]*?<\/section>/)?.[0]??'';
  assert.match(screen,/This model does not support images/);
  assert.equal(screen.match(/disabled=""/g)?.length,2);
  assert.match(screen,/monitor-off/);
});
test('muted audio channels cannot send, but a supported screen can send once while continuous capture is off',()=>{
  const html=streams({screenSupported:true});
  assert.match(html,/mic-off/);
  assert.match(html,/volume-x/);
  assert.match(html,/aria-label="Microphone · Send selected sources now · Off" disabled=""/);
  assert.match(html,/aria-label="System audio · Send selected sources now · Off" disabled=""/);
  const screen=html.match(/<section[^>]+aria-label="Screen">[\s\S]*?<\/section>/)?.[0]??'';
  assert.doesNotMatch(screen,/disabled=""/);
  assert.match(screen,/Send screenshot now/);
});
test('dispatch receipts show only channels actually sent',()=>{
  setLanguage('en');
  const receipt=lastSent=>renderToStaticMarkup(React.createElement(SendActivity,{lastSent}));
  assert.equal(receipt(null),'');
  const html=receipt({at:1000,frames:3,mic:1,system:0});
  assert.match(html,/Microphone × 1/);
  assert.match(html,/Screenshots × 3/);
  assert.doesNotMatch(html,/System audio/);
});
test('direct audio does not promise a transcript and hybrid clearly marks a missing backup or retry',()=>{
  const audioRoute={mode:'direct',requested:'hybrid',target:'google:audio',stt:false};
  const html=streams({audioRoute,micActive:true,micTranscribing:true});
  assert.match(html,/Direct audio · no transcript/);
  assert.doesNotMatch(html,/being transcribed|Recognized speech/);
  const status=snapshot=>renderToStaticMarkup(React.createElement(AudioRouteStatus,{snapshot}));
  assert.match(status({audioRoute}),/Direct audio · no backup/);
  assert.match(status({audioRoute:{...audioRoute,mode:'hybrid',stt:true},audioFallback:true}),/Text fallback/);
  assert.equal(status({audioRoute,sleeping:true}),'');
});

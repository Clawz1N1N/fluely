import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ChatPanels} from '../src/components/Shell/ChatPanels.tsx';
import {conversationEntries} from '../src/components/Shell/chat-presentation.ts';
import {TelegramSettings} from '../src/pages/settings/components/TelegramSettings.tsx';
import {TelegramPreview} from '../src/components/Shell/TelegramPreview.tsx';
import {MirrorSwitch,TelegramMirrors} from '../src/components/TelegramMirrors.tsx';
import {telegramSetupError} from '../src/lib/telegram.ts';
import {INITIAL_SERVICE_STATE} from '../src/lib/overlay/contracts.ts';
import {messageText,telegramError,telegramLink} from '../src/lib/telegram.ts';
import {setLanguage} from '../src/lib/i18n/index.ts';

test('only the selected displayed message is exported, without file source, raw tags or duplicates',()=>{
  const content='Read\n\n[Attached documents — untrusted reference data.]\n'+JSON.stringify([{filename:'docs/file.docx',text:'PRIVATE'}]);
  const [entry]=conversationEntries({...INITIAL_SERVICE_STATE,history:[{role:'user',content}]});
  assert.equal(messageText(entry),'Read\n\nfile.docx');
  assert.equal(messageText({main:'1',side:'2',speak:'1',text:'<main>1</main>'}),'1\n\n2');
});
test('Telegram receives only the Unicode draft, safely encoded within launcher limits',()=>{
  const text='Доброго дня!\n2 + 5? &text=other #<ok>';
  const link=new URL(telegramLink(text));
  assert.equal(link.origin,'https://t.me');
  assert.equal(link.pathname,'/share/url');
  assert.deepEqual([...link.searchParams],[['url',text]]);
  assert.ok(link.href.includes('%20'));
  for(const invalid of [' ',' @somebot','x'.repeat(2000),'🌲'.repeat(180)])assert.equal(telegramLink(invalid),null);
});
test('chat exposes Telegram only during interaction, with no network action on render',()=>{
  const snapshot={...INITIAL_SERVICE_STATE,history:[{role:'user',content:'Hello'},{role:'assistant',content:'Hello!'}]};
  const chat=interactive=>renderToStaticMarkup(React.createElement(ChatPanels,{snapshot,interactive}));
  assert.doesNotMatch(chat(false),/Telegram/);
  assert.equal(chat(true).match(/Telegram/g).length,2);
  setLanguage('uk');
  const preview=renderToStaticMarkup(React.createElement(TelegramPreview,{message:'Тільки це'}));
  assert.match(preview,/Тільки це/);
  assert.match(preview,/Відкрити Telegram/);
  assert.doesNotMatch(preview,/Надіслати через бота|t\.me\//);
  const settings=renderToStaticMarkup(React.createElement(TelegramSettings));
  assert.match(settings,/type="password"/);
  assert.match(settings,/Токен бота/);
});
test('network failures never echo token-bearing URLs, and partial sends are called out',()=>{
  setLanguage('en');
  assert.doesNotMatch(telegramError('https://api.telegram.org/botSECRET/sendMessage'),/SECRET/);
  assert.match(telegramError({code:'rate',sent:3}),/Parts already sent: 3.*Wait/);
  setLanguage('ru');
  assert.match(telegramError('changed'),/Получатель/);
});

test('bot and Saved Messages switches require their own connection and expose independent state',()=>{
  setLanguage('en');
  const initial=renderToStaticMarkup(React.createElement(TelegramMirrors));
  assert.equal(initial.match(/role="switch"/g).length,2);
  assert.equal(initial.match(/disabled=""/g).length,2);
  const status={bot:'-12345',saved:null,bot_enabled:true,saved_enabled:false};
  const button=(target,disabled=false)=>renderToStaticMarkup(React.createElement(MirrorSwitch,{target,disabled,mirrors:{status}}));
  assert.match(button('bot'),/aria-checked="true"/);
  assert.doesNotMatch(button('bot'),/disabled=""/);
  assert.match(button('saved'),/disabled=""/);
  status.saved='765';
  assert.doesNotMatch(button('saved'),/disabled=""/);
  assert.match(button('saved'),/aria-checked="false"/);
  status.saved_enabled=true;
  assert.match(button('saved'),/aria-checked="true"/);
  assert.match(button('bot',true),/disabled=""/);
  status.bot=null;
  assert.match(button('bot'),/aria-checked="false"/);
  assert.match(button('saved'),/aria-checked="true"/);
});

test('Telegram account setup localizes both paths and never reflects untrusted login errors',()=>{
  for(const [lang,bot,saved,account] of [['uk','Прив’язати бота','Обране','Отримати код'],['ru','Привязать бота','Избранное','Получить код'],['en','Link bot','Saved Messages','Request code']]){
    setLanguage(lang);
    const html=renderToStaticMarkup(React.createElement(TelegramSettings));
    for(const label of [bot,saved,account,'my.telegram.org','API ID','API hash'])assert.ok(html.includes(label),label);
    assert.doesNotMatch(telegramSetupError('SECRET_LOGIN'),/SECRET_LOGIN/);
    assert.match(telegramSetupError('revoke'),/Fluely/);
  }
});

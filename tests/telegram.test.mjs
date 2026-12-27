import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ChatPanels} from '../src/components/Shell/ChatPanels.tsx';
import {conversationEntries} from '../src/components/Shell/chat-presentation.ts';
import {TelegramSettings} from '../src/pages/settings/components/TelegramSettings.tsx';
import {TelegramPreview} from '../src/components/Shell/TelegramPreview.tsx';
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

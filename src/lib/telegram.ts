import {t} from '@/lib/i18n';
import type {ConversationEntry} from '@/components/Shell/chat-presentation';

export function messageText(entry:ConversationEntry):string {
  const blocks=[entry.main,entry.side,entry.speak].filter(Boolean);
  return (blocks.length?[...new Set(blocks)].join('\n\n'):entry.text).trim();
}

// Telegram Desktop's ShareUrl needs a nonempty first field. Supply only the
// draft, with no promotional link. It rejects inline bot queries beginning @.
export function telegramLink(text:string):string|null {
  if(!text.trim()||text.length>2000||/^[\s\ufffc]*@/.test(text))return null;
  const link='https://t.me/share/url?url='+encodeURIComponent(text);
  return link.length<=2000?link:null;
}

export function telegramError(error:unknown):string {
  const failure=error as {code?:string;sent?:number}|null;
  const code=typeof error==='string'?error:failure?.code;
  let message:string;
  switch(code){
    case 'store':message=t('Unable to access the system credential store.');break;
    case 'token':message=t('Check your Telegram bot token.');break;
    case 'chat':message=t('Check the chat ID and bot permissions. Start the bot in Telegram first.');break;
    case 'changed':message=t('Destination changed. Reopen the Telegram preview.');break;
    case 'rate':message=t('Telegram is busy. Wait before sending again.');break;
    case 'size':message=t('Shorten this message before sending.');break;
    default:message=t('Delivery unconfirmed. Check Telegram before retrying.');
  }
  return failure?.sent?t('Parts already sent: {count}.',{count:failure.sent})+' '+message:message;
}

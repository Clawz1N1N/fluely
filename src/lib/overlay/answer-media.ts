import type {SessionCoordinator} from './session-store';
import type {ScreenMark} from './screen-marks';
import {t} from '@/lib/i18n';
import {wantsAnswerImages,renderAnswerImages} from './answer-images';

export function splitAnswerMedia(raw:string){
  const images:string[]=[];
  const text=raw.replace(/!\[[^\]\n]{0,300}\]\(\s*<?data:image\/[^)\n]*(?:\)|$)/gi,value=>{
    if(images.length<6&&value.length<8*1024*1024+400)images.push(value);
    return '';
  });
  return {text:text.trim(),images};
}

export async function archiveImages(sessions:SessionCoordinator,invoke:<T>(command:string)=>Promise<T>,
  parts:string[],marks:ScreenMark[],images:string[],signal:AbortSignal,request_id?:number){
  const id=sessions.current?.id;
  if(!id||signal.aborted||typeof document==='undefined')return;
  const text=[...new Set(parts.map(s=>s.trim()).filter(Boolean)),...images].join('\n\n');
  const active=await invoke<boolean>('telegram_mirror_active').catch(()=>false);
  const force=active&&(await invoke<{telegram_answer_png?:boolean}>('get_chat_preferences')).telegram_answer_png!==false;
  if(!force&&!marks.length&&!wantsAnswerImages(text)&&!images.length)return;
  let figures=0,first:[string,string]|undefined;
  const pngs=await renderAnswerImages(text,marks,force,n=>{figures=n;});
  for(const [index,base64] of pngs.entries()){
    if(signal.aborted)return;
    const event=await sessions.appendTo(id,{kind:'illustration',timestamp:Date.now(),text:'',request_id,mode:'awake',
      ...(index>=figures?{channel:'reply-page'}:{})},{mime:'image/png',base64});
    if(!first&&index<figures&&event.image_ref)first=[id,event.image_ref];
  }
  if(!figures&&(marks.length||images.length))throw Error(t('Could not render the answer image.'));
  return first;
}

import {memo,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {Markdown} from '@/components/Markdown';
import {AnswerImage} from '../AnswerImage';
import {captionPlacement,type ScreenMark} from '@/lib/overlay/screen-marks';
import './screen-hud.css';

type Hud={main:string;side:string;figure?:[string,string]};

function useOverlayValue<T>(eventName:string,command:string,initial:T) {
  const [value,setValue]=useState(initial);
  useEffect(()=>{
    let disposed=false,received=false;
    let unlisten:(()=>void)|undefined;
    void getCurrentWindow().listen<T>(eventName,event=>{
      received=true;
      if(!disposed)setValue(event.payload);
    }).then(async stop=>{
      if(disposed){stop();return;}
      unlisten=stop;
      const saved=await invoke<T>(command);
      if(!disposed&&!received)setValue(saved);
    }).catch(console.error);
    return ()=>{disposed=true;unlisten?.();};
  },[eventName,command]);
  return value;
}

export function ScreenMarksWindow() {
  const marks=useOverlayValue<ScreenMark[]>('fluely-screen-marks','get_screen_marks',[]);
  const hud=useOverlayValue<Hud|null>('fluely-screen-hud','get_screen_hud',null);
  const placement=useMemo(()=>captionPlacement(marks),[marks]);
  const text=[...new Set([hud?.main,hud?.side].filter(Boolean))].join('\n\n');
  const pane=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const node=pane.current;
    if(!node||!node.firstElementChild)return;
    const follow=()=>{node.scrollTop=node.scrollHeight;};
    follow();
    const observer=new ResizeObserver(follow);
    observer.observe(node.firstElementChild);
    return ()=>observer.disconnect();
  },[text,placement]);
  const {left,top,width,height,clip}=placement;
  return <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden select-none">
    <Drawings marks={marks} clip={!!text&&clip}/>
    {hud?.figure&&!marks.length&&<div className="absolute left-1/2 top-[2vh] w-[48vmin] -translate-x-1/2 [&_img]:mx-auto [&_img]:max-h-[48vh] [&_img]:object-contain">
      <AnswerImage key={hud.figure[1]} sessionId={hud.figure[0]} mediaRef={hud.figure[1]}/>
    </div>}
    {text&&<div ref={pane} className="screen-caption absolute overflow-hidden" style={{
      left:left/10+'%',top:top/10+'%',width:width/10+'%',height:height/10+'%',
    }}><div><Markdown passive>{text}</Markdown></div></div>}
  </div>;
}

const Drawings=memo(function Drawings({marks,clip}:{marks:ScreenMark[];clip:boolean}){
  return <div className="absolute inset-0" style={{clipPath:clip?'polygon(evenodd,0% 0%,100% 0%,100% 100%,0% 100%,0% 0%,9% 55%,91% 55%,91% 76%,9% 76%,9% 55%)':undefined}}>
    {marks.map(mark => <div key={mark.id} className="absolute" style={{
      left: mark.x / 10 + '%', top: mark.y / 10 + '%',
      width: mark.width / 10 + '%', height: mark.height / 10 + '%',
    }}>
      {mark.kind === 'note'
        ? <div className="max-h-full w-full overflow-hidden break-words rounded-md border border-sky-300/85 bg-slate-950/90 px-3 py-2 text-sm text-white shadow-md"><Markdown passive>{mark.text ?? ''}</Markdown></div>
        : mark.kind==='box'||mark.kind==='ellipse'
          ? <div className={'h-full border-2 border-sky-300 bg-sky-400/10 '+(mark.kind==='box'?'rounded':'rounded-[50%]')}/>
          : <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full overflow-visible text-sky-300">
              {mark.kind==='arrow'&&<defs><marker id={'arrow-'+mark.id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 0 L 10 5 L 0 10 Z" fill="currentColor"/></marker></defs>}
              <polyline points={(mark.points??[[0,0],[1000,1000]]).map(([x,y])=>x/10+','+y/10).join(' ')} fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" markerEnd={mark.kind==='arrow'?'url(#arrow-'+mark.id+')':undefined}/>
            </svg>}
    </div>)}
  </div>;
});

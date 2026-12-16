import {useEffect, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {Markdown} from '@/components/Markdown';
import type {ScreenMark} from '@/lib/overlay/screen-marks';

export function ScreenMarksWindow() {
  const [marks, setMarks] = useState<ScreenMark[]>([]);
  useEffect(() => {
    let disposed = false;
    let received = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().listen<ScreenMark[]>('fluely-screen-marks', event => {
      received = true;
      if (!disposed) setMarks(event.payload);
    }).then(async stop => {
      if (disposed) { stop(); return; }
      unlisten = stop;
      const saved = await invoke<ScreenMark[]>('get_screen_marks');
      if (!disposed && !received) setMarks(saved);
    }).catch(console.error);
    return () => { disposed = true; unlisten?.(); };
  }, []);

  return <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden select-none">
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
}
import {lazy, Suspense, StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {ThemeProvider} from './contexts/theme.context';
import './global.css';

// Each Tauri webview owns a JS heap. Load only its role, especially for
// floating buttons where loading the editor and math renderer is expensive.
const label = getCurrentWindow().label;
const root = createRoot(document.getElementById('root')!);
const themed = (node:React.ReactNode) => <ThemeProvider>{node}</ThemeProvider>;
function view(){
  if (/Android/i.test(navigator.userAgent)) {
    document.documentElement.dataset.fluelyDashboard='true';
    const Mobile = lazy(()=>import('./components/MobileApp'));
    return themed(<Mobile/>);
  }
  if(label==='main'){
    const Service = lazy(()=>import('./components/ServiceRuntime'));
    return <Service/>;
  }
  if(label.startsWith('capture-overlay-')){
    const Overlay = lazy(()=>import('./components/Overlay'));
    return <Overlay monitorIndex={Number(label.split('-')[2])||0}/>;
  }
  if(label.startsWith('screen-marks-')){
    document.documentElement.dataset.overlayShell='true';
    const Marks = lazy(()=>import('./components/Shell/ScreenMarksWindow').then(m=>({default:m.ScreenMarksWindow})));
    return <Marks/>;
  }
  if(/^(strip-|button-|panel-|status$|answer$)/.test(label)){
    document.documentElement.dataset.overlayShell='true';
    const Shell = lazy(async()=>{
      if(label==='answer')return {default:(await import('./components/Shell/AnswerWindow')).AnswerWindow};
      if(label==='status')return {default:(await import('./components/Shell/StatusWindow')).StatusWindow};
      if(label.startsWith('panel-'))return {default:(await import('./components/Shell/Panel')).ShellPanel};
      if(label.startsWith('button-'))return {default:(await import('./components/Shell/ShellButton')).ShellButton};
      if(label==='strip-top'||label==='strip-bottom')return {default:(await import('./components/Shell/ShellTopStrip')).ShellTopStrip};
      return {default:(await import('./components/Shell/ShellSideStrip')).ShellSideStrip};
    });
    return <StrictMode>{themed(<Shell/>)}</StrictMode>;
  }
  document.documentElement.dataset.fluelyDashboard='true';
  const Dashboard=lazy(async()=>{
    const [{AppProvider},{default:Routes}]=await Promise.all([import('./contexts/app.context'),import('./routes')]);
    return {default:()=> <AppProvider><Routes/></AppProvider>};
  });
  return <StrictMode>{themed(<Dashboard/>)}</StrictMode>;
}
root.render(<Suspense fallback={null}>{view()}</Suspense>);

import type {ScreenMark} from './screen-marks';
import {drawMathDiagram} from './math-diagrams';

const maxImages=16, maxEncoded=8*1024*1024, maxPixels=8_000_000;
const inline=/!\[[^\]\n]{0,300}\]\(\s*<?data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})>?\s*\)/gi;
const mathPattern=/(?:\$\$[\s\S]+?\$\$|(?:^|[^\\$])\$(?![\s$])[^$\n]*[^\s$\\]\$(?!\d)|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/;
const ink='#162744', accent='#0b6c83', paper='#ffffff';

export function wantsAnswerImages(text:string):boolean{
  return mathPattern.test(text)||/!\[[^\]\n]{0,300}\]\(\s*<?data:image\/(?:png|jpe?g|webp);base64,/i.test(text);
}

function canvas(width:number,height:number){
  const node=document.createElement('canvas');
  node.width=Math.ceil(width);node.height=Math.ceil(height);
  const context=node.getContext('2d');
  if(!context)throw Error('Canvas unavailable');
  context.fillStyle=paper;
  context.fillRect(0,0,node.width,node.height);
  return context;
}

// Check the actual encoding and advertised dimensions before invoking a browser
// decoder. SVG, remote images, file paths and HTML never reach an image sink.
function dimensions(data:Uint8Array,format:string):[number,number]|undefined{
  if(data.length<30)return;
  const view=new DataView(data.buffer,data.byteOffset,data.length);
  if(format==='png'&&view.getUint32(0)===0x89504e47&&view.getUint32(4)===0x0d0a1a0a&&view.getUint32(12)===0x49484452)
    return [view.getUint32(16),view.getUint32(20)];
  if(format==='webp'&&view.getUint32(0)===0x52494646&&view.getUint32(8)===0x57454250){
    const chunk=view.getUint32(12);
    if(chunk===0x56503858&&!(data[20]&2))return [(view.getUint32(24,true)&0xffffff)+1,(view.getUint32(26,true)>>>8)+1];
    if(chunk===0x5650384c&&data[20]===0x2f)return [(view.getUint16(21,true)&0x3fff)+1,((view.getUint32(21,true)>>>14)&0x3fff)+1];
    if(chunk===0x56503820)return [view.getUint16(26,true)&0x3fff,view.getUint16(28,true)&0x3fff];
  }
  if((format==='jpeg'||format==='jpg')&&view.getUint16(0)===0xffd8){
    for(let i=2;i+9<data.length&&data[i]===255;){
      const marker=data[i+1],size=view.getUint16(i+2);
      if(marker===0xda||size<2||i+2+size>data.length)break;
      if([0xc0,0xc1,0xc2].includes(marker)&&size>=8)return [view.getUint16(i+7),view.getUint16(i+5)];
      i+=size+2;
    }
  }
}

async function raster(encoded:string,format:string){
  if(encoded.length>maxEncoded)return;
  const decoded=atob(encoded);
  const data=Uint8Array.from(decoded,c=>c.charCodeAt(0));
  const [w,h]=dimensions(data,format)??[0,0];
  if(!w||!h||w*h>maxPixels||Math.max(w,h)>8192||Math.max(w/h,h/w)>20)return;
  const img=new Image();
  img.src='data:image/'+(format==='jpg'?'jpeg':format)+';base64,'+encoded;
  await img.decode();
  if(img.naturalWidth*img.naturalHeight!==w*h)return;
  const scale=Math.min(1,1400/Math.max(w,h));
  const ctx=canvas(img.naturalWidth*scale,img.naturalHeight*scale);
  ctx.drawImage(img,0,0,ctx.canvas.width,ctx.canvas.height);
  return ctx.canvas;
}

type Tree=ReturnType<typeof import('mdast-util-from-markdown').fromMarkdown>;
type Node=Tree|Tree['children'][number]|import('mdast').PhrasingContent|import('mdast').ListItem;
type Context=CanvasRenderingContext2D;

// Only allowlisted text styles are constructed. KaTeX controls the geometry of
// its own glyphs, fraction bars and radical paths, using the bundled fonts.
async function typeset(text:string,width:number,size:number){
  const [{fromMarkdown},{mathFromMarkdown},{math},{default:katex},{normalizeMathDelimiters}]=await Promise.all([
    import('mdast-util-from-markdown'),import('mdast-util-math'),import('micromark-extension-math'),import('katex'),import('@/components/Markdown'),
  ]);
  const source=normalizeMathDelimiters(text).replace(/^\|[^\n]+\|\r?\n\|[ :|-]+\|\r?\n(?:\|[^\n]+\|(?:\r?\n|$))+/gm,table=>
    table.trim().split(/\r?\n/).filter((_,i)=>i!==1).map(row=>row.slice(1,-1).trim().replace(/\s*\|\s*/g,'   ·   ')).join('  \n')+'\n\n');
  const tree=fromMarkdown(source,{extensions:[math()],mdastExtensions:[mathFromMarkdown()]});
  let hasMath=false,count=0;
  const root=document.createElement('div');
  root.style.cssText='position:fixed;left:0;top:0;opacity:0;pointer-events:none;contain:layout style;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;color:'+ink+';width:'+width+'px;font:'+size+'px/1.58 Arial,sans-serif';
  root.setAttribute('aria-hidden','true');
  root.inert=true;
  function add(n:Node,parent:HTMLElement,depth:number){
    if(depth>28||++count>3000)return;
    const el=document.createElement('span');
    switch(n.type){
      case 'root':break;
      case 'paragraph':case 'blockquote':case 'list':if(!parent.dataset.bullet)el.style.cssText='display:block;margin-bottom:.44em';break;
      case 'heading':el.style.cssText='display:block;font-weight:700;margin-bottom:.35em;color:'+accent+';font-size:'+(n.depth===1?'1.4em':'1.2em');break;
      case 'strong':el.style.fontWeight='700';break;
      case 'emphasis':el.style.fontStyle='italic';break;
      case 'listItem':el.style.display='block';el.dataset.bullet='1';el.append('•  ');break;
      case 'link':case 'linkReference':el.style.color=accent;break;
      case 'text':parent.append(n.value);return;
      case 'break':parent.append('\n');return;
      case 'code':case 'inlineCode':
        el.style.cssText='font:0.88em/1.5 monospace;color:#325983';
        if(n.type==='code')el.style.display='block';
        el.textContent=n.value;break;
      case 'math':case 'inlineMath':
        hasMath=true;
        try{
          if(n.value.length>2000)throw Error('Long formula');
          katex.render(n.value,el,{displayMode:n.type==='math',output:'html',trust:false,maxSize:8,maxExpand:300,strict:'ignore'});
        }catch{el.textContent=n.value;}
        break;
      default:return;
    }
    parent.append(el);
    if('children' in n)for(const child of n.children)add(child as Node,el,depth+1);
  }
  add(tree,root,0);
  document.body.append(root);
  try{
    root.getBoundingClientRect();
    await document.fonts.ready;
    const origin=root.getBoundingClientRect();
    const boxWidth=Math.max(width,root.scrollWidth),height=root.scrollHeight;
    const draw=measure(root,origin);
    return {width:boxWidth,height,draw,hasMath};
  }finally{root.remove();}
}

type Draw={top:number;bottom:number;paint:(c:Context)=>void};
function measure(root:HTMLElement,origin:DOMRect){
  const draw:Draw[]=[];
  const range=document.createRange();
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
  const metrics=canvas(1,1);
  for(let n=walker.nextNode();n&&draw.length<14000;n=walker.nextNode()){
    if(n instanceof SVGPathElement){
      const matrix=n.getScreenCTM(),group=n.ownerSVGElement?.parentElement;
      if(!matrix||!group)continue;
      const rect=group.getBoundingClientRect(),top=rect.top-origin.top;
      const path=new Path2D(n.getAttribute('d')??'');
      const color=getComputedStyle(n).color;
      draw.push({top,bottom:top+rect.height,paint:c=>{
        c.save();c.beginPath();c.rect(rect.left-origin.left,top,rect.width,rect.height);c.clip();
        c.transform(matrix.a,matrix.b,matrix.c,matrix.d,matrix.e-origin.left,matrix.f-origin.top);
        c.fillStyle=color;c.fill(path);c.restore();
      }});
      continue;
    }
    if(n instanceof HTMLElement){
      const style=getComputedStyle(n);
      const horizontal=parseFloat(style.borderBottomWidth),vertical=parseFloat(style.borderRightWidth);
      const upper=parseFloat(style.borderTopWidth),start=parseFloat(style.borderLeftWidth);
      if(!horizontal&&!vertical&&!upper&&!start)continue;
      const rect=n.getBoundingClientRect(),top=rect.top-origin.top,left=rect.left-origin.left;
      const color=style.color;
      draw.push({top,bottom:top+rect.height,paint:c=>{
        c.fillStyle=color;
        if(horizontal)c.fillRect(left,top+rect.height-horizontal,rect.width,horizontal);
        if(vertical)c.fillRect(left+rect.width-vertical,top,vertical,rect.height);
        if(upper)c.fillRect(left,top,rect.width,upper);
        if(start)c.fillRect(left,top,start,rect.height);
      }});
      continue;
    }
    if(!(n instanceof Text)||!n.data.trim())continue;
    const style=getComputedStyle(n.parentElement!);
    const font=[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' '),color=style.color;
    metrics.font=font;
    const m=metrics.measureText('A');
    const shift=(m.fontBoundingBoxAscent-m.fontBoundingBoxDescent)/2||parseFloat(style.fontSize)*0.34;
    // Browser layout wraps prose. Group characters on the same line so ligatures
    // and kerning match the source and long words never run off the right edge.
    for(let start=0;start<n.length;){
      range.setStart(n,start);range.setEnd(n,n.length);
      let end=n.length;
      if(range.getClientRects().length>1){
        let lo=start+1,hi=end;
        while(lo<hi){
          const mid=(lo+hi+1)>>>1;range.setEnd(n,mid);
          if(range.getClientRects().length<=1)lo=mid;else hi=mid-1;
        }
        end=lo;range.setEnd(n,end);
      }
      const rect=range.getBoundingClientRect(),text=n.data.slice(start,end);
      start=end;
      if(!text.trim())continue;
      const left=rect.left-origin.left,top=rect.top-origin.top,bottom=top+rect.height;
      draw.push({top,bottom,paint:c=>{
        c.font=font;c.fillStyle=color;c.fillText(text,left,top+rect.height/2+shift);
      }});
    }
  }
  // Don't break a formula across pages, even if its numerator and denominator
  // would fit on different lines.
  for(const formula of Array.from(root.querySelectorAll('.katex'))){
    const rect=formula.getBoundingClientRect();
    draw.push({top:rect.top-origin.top,bottom:rect.bottom-origin.top,paint:()=>{}});
  }
  return draw;
}

async function textPages(text:string,force:boolean,limit:number,add:(canvas:HTMLCanvasElement)=>void){
  const page=await typeset(text,740,22);
  if(!page.draw.length||(!page.hasMath&&!force))return;
  const height=page.draw.reduce((bottom,item)=>Math.max(bottom,item.bottom),0);
  const scale=Math.min(2,1480/page.width,1700*limit/height);
  for(let index=0,offset=0;index<limit&&offset<height;index++){
    const maxHeight=index===limit-1?height-offset:1920/scale;
    let end=Math.min(height,offset+maxHeight);
    if(end<height){
      for(let i=0;i<64;i++){
        const edge=page.draw.find(d=>d.top<end&&d.bottom>end);
        if(!edge||edge.top<=offset+maxHeight/2)break;
        end=edge.top;
      }
    }
    const c=canvas(1600,Math.max(160,Math.min(4200,(end-offset)*scale+100)));
    c.fillStyle=accent;c.fillRect(0,0,c.canvas.width,9);
    c.translate(60,50);c.scale(scale,scale);c.translate(0,-offset);
    for(const item of page.draw)if(item.bottom>offset&&item.top<end)item.paint(c);
    add(c.canvas);offset=end;
  }
}

async function drawDiagram(marks:ScreenMark[]){
  const c=canvas(1664,1664);
  c.translate(32,32);c.scale(1.6,1.6);
  c.lineWidth=3.2;c.lineCap='round';c.lineJoin='round';
  for(const m of marks){
    const {x,y,width:w,height:h}=m;
    c.strokeStyle=m.kind==='path'?accent:ink;c.beginPath();
    if(m.kind==='note')continue;
    if(m.kind==='box')c.rect(x,y,w,h);
    else if(m.kind==='ellipse')c.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,Math.PI*2);
    else{
      const points=(m.points??[[0,0],[1000,1000]]).map(([u,v])=>[x+w*u/1000,y+h*v/1000]);
      for(const [px,py] of points)c.lineTo(px,py);
      if(m.kind==='arrow'&&points.length>1){
        const [tx,ty]=points[points.length-1],[px,py]=points[points.length-2];
        const a=Math.atan2(ty-py,tx-px);
        for(const angle of [a-0.45,a+0.45]){c.moveTo(tx,ty);c.lineTo(tx-Math.cos(angle)*14,ty-Math.sin(angle)*14);}
      }
    }
    c.stroke();
  }
  for(const m of marks){
    if(m.kind!=='note'||!m.text)continue;
    const note=await typeset(m.text,Math.max(60,m.width),21);
    const scale=Math.min(1,m.width/note.width,m.height/Math.max(note.height,1));
    c.save();c.translate(m.x,m.y);c.scale(scale,scale);
    for(const item of note.draw)item.paint(c);
    c.restore();
  }
  return c.canvas;
}

export async function renderAnswerImages(text:string,marks:ScreenMark[],forceText=false,onFigures?:(count:number)=>void):Promise<string[]>{
  const output:string[]=[];
  if(typeof document==='undefined'||(!marks.length&&!forceText&&!wantsAnswerImages(text)))return output;
  const add=(node:HTMLCanvasElement)=>{
    const png=node.toDataURL('image/png').split(',')[1];
    node.width=node.height=0;
    if(png&&png.length<=maxEncoded&&!output.includes(png)&&output.length<maxImages)output.push(png);
  };
  const groups=new Map<string,ScreenMark[]>();
  for(const mark of marks.slice(0,32)){
    if(mark.diagram){
      if(output.length===maxImages)break;
      const ctx=canvas(1664,1664);
      drawMathDiagram(ctx,mark.diagram);
      add(ctx.canvas);continue;
    }
    if(!groups.has(mark.monitor))groups.set(mark.monitor,[]);
    groups.get(mark.monitor)!.push(mark);
  }
  for(const group of groups.values()){
    if(output.length===maxImages)break;
    add(await drawDiagram(group));
  }
  let scanned=0;
  for(const match of text.matchAll(inline)){
    if(++scanned>6||output.length===maxImages)break;
    try{
      const image=await raster(match[2],match[1].toLowerCase());
      if(image)add(image);
    }catch{/* A damaged attachment must not prevent delivery of other images. */}
  }
  onFigures?.(output.length);
  const prose=text.replace(inline,'').trim().slice(0,24000);
  if(output.length<maxImages&&prose&&(forceText||mathPattern.test(prose)))
    await textPages(prose,forceText,maxImages-output.length,add);
  return output;
}

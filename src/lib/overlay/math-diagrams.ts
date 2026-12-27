export type MathDiagram =
  | {kind:'euclid';steps:{a:number;b:number;q:number;r:number}[]}
  | {kind:'row-add';rows:number[][];from:number;to:number;factor:number};

export function mathDiagram(value:unknown):MathDiagram|undefined{
  if(!value||typeof value!=='object')return;
  const {op,a,b,rows,from,to,factor}=value as Record<string,unknown>;
  const int=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&Math.abs(v)<1e9;
  if(op==='euclid'&&int(a)&&int(b)&&a>=b&&b>0){
    const steps=[];
    for(let x=a,y=b;y;){
      steps.push({a:x,b:y,q:Math.floor(x/y),r:x%y});
      [x,y]=[y,x%y];
    }
    return {kind:'euclid',steps};
  }
  if(op==='row-add'&&Array.isArray(rows)&&rows.length>=2&&rows.length<=8&&
    rows.every(row=>Array.isArray(row)&&row.length>0&&row.length<=8&&row.length===rows[0].length&&row.every(int))&&
    int(from)&&int(to)&&from!==to&&Math.min(from,to)>=1&&Math.max(from,to)<=rows.length&&int(factor)&&factor){
    return {kind:'row-add',rows,from,to,factor};
  }
}

export function drawMathDiagram(ctx:CanvasRenderingContext2D,diagram:MathDiagram){
  const ink='#162744',accent='#076c83';
  ctx.fillStyle=ink;ctx.strokeStyle=ink;ctx.lineWidth=3;ctx.lineJoin='round';
  const line=(...points:number[][])=>{
    ctx.beginPath();for(const [x,y] of points)ctx.lineTo(x,y);ctx.stroke();
  };
  ctx.textBaseline='middle';
  if(diagram.kind==='euclid'){
    const {steps}=diagram;
    // Each remainder sits under the dividend, to the right of the next dividend.
    const digits=(n:number)=>String(n).length;
    const units=(n:number)=>Math.max(5,digits(n)+2);
    const column=(i:number)=>Math.max(units(steps[i].b),digits(steps[i].q)+3,i?0:digits(steps[i].b)+3,i?digits(steps[i].b)+3:0);
    const scale=Math.min(58,1490/(steps.reduce((s,_,i)=>s+column(i),0)+units(steps[steps.length-1].a)),1500/(steps.length*5.6+1));
    const dy=scale*2.8;
    let x=1570-column(0)*scale,y=90;
    ctx.textAlign='right';
    for(const [i,{a,b,q,r}] of steps.entries()){
      ctx.font='500 '+scale*1.34+'px Arial';
      const left=x-(i+1<steps.length?column(i+1):units(a))*scale;
      ctx.fillText((i?'':'a = ')+a,x-0.4*scale,y);
      ctx.fillText('−',left+scale,y+dy*.55);
      ctx.fillText(String(a-r),x-0.4*scale,y+dy);
      ctx.textAlign='left';
      ctx.fillText(String(b),x+0.28*scale,y);
      const sub=(v:number)=>String(v).replace(/\d/g,d=>String.fromCharCode(8320+Number(d)));
      const offset=ctx.measureText(String(b)).width+scale*.36;
      ctx.fillStyle=accent;ctx.font=scale+'px Arial';
      ctx.fillText(i?' = r'+sub(i):' = b',x+offset,y);
      ctx.fillText(q+' = q'+sub(i+1),x+0.36*scale,y+dy);
      ctx.fillStyle=ink;ctx.textAlign='right';
      line([x,y-.78*dy],[x,y+1.52*dy],[left+scale,y+1.52*dy]);
      line([x,y+.48*dy],[x+column(i)*scale*.92,y+.48*dy]);
      ctx.font='500 '+scale*1.34+'px Arial';
      if(!r)ctx.fillText('0',x-.4*scale,y+2*dy);
      x=left;y+=2*dy;
    }
    return;
  }
  const {rows,from,to,factor}=diagram;
  const height=Math.min(170,1280/rows.length),width=1050/rows[0].length;
  const top=832-height*rows.length/2,bottom=1664-top;
  const mid=(index:number)=>top+(index-.5)*height;
  line([185,top],[140,top],[140,bottom],[185,bottom]);
  line([1195,top],[1240,top],[1240,bottom],[1195,bottom]);
  ctx.font='500 '+Math.min(74,height*.55)+'px Arial';ctx.textAlign='center';
  rows.forEach((row,i)=>row.forEach((v,j)=>ctx.fillText(String(v),165+(j+.5)*width,mid(i+1),width*.88)));
  ctx.fillStyle=accent;ctx.strokeStyle=accent;ctx.lineWidth=7;
  ctx.fillText(String(factor).replace('-','−'),1355,mid(from),170);
  line([1460,mid(from)],[1540,mid(from)],[1540,mid(to)],[1270,mid(to)]);
  line([1300,mid(to)-18],[1270,mid(to)],[1300,mid(to)+18]);
}

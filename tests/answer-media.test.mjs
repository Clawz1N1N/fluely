import test from 'node:test';
import assert from 'node:assert/strict';
import {parseScreenReply} from '../src/lib/overlay/screen-marks.ts';
import {mathDiagram,drawMathDiagram} from '../src/lib/overlay/math-diagrams.ts';
import {getStreamingContent} from '../src/lib/functions/common.function.ts';
import {splitAnswerMedia} from '../src/lib/overlay/answer-media.ts';
import {conversationEntries} from '../src/components/Shell/chat-presentation.ts';

function layout(command){
  const marks=parseScreenReply('<fluely-image>'+JSON.stringify([command])+'</fluely-image>').illustrations;
  const labels=[],paths=[];
  drawMathDiagram({
    fillText:(text,x,y)=>labels.push({text,x,y}),
    beginPath:()=>paths.push([]),lineTo:(x,y)=>paths.at(-1).push({x,y}),stroke:()=>{},
    measureText:t=>({width:t.length*30}),
  },marks[0].diagram);
  return {labels,paths,diagram:marks[0].diagram};
}
test('Euclidean long division steps descend to the left with one remainder at each junction',()=>{
  const {diagram,labels,paths}=layout({op:'euclid',a:21125,b:9061});
  assert.deepEqual(diagram.steps.map(s=>[s.q,s.r]),[[2,3003],[3,52],[57,39],[1,13],[3,0]]);
  const steps=paths.filter(p=>p.length===3);
  assert.equal(steps.length,5);
  for(let i=1;i<steps.length;i++){
    assert.ok(steps[i][0].x<steps[i-1][0].x&&steps[i][0].y>steps[i-1][0].y);
  }
  assert.equal(labels.filter(l=>l.text==='3003').length,2);
  assert.equal(labels.at(-1).text,'0');
  assert.equal(mathDiagram({op:'euclid',a:1,b:0}),undefined);
});
test('matrix addition places signed factor outside closed bracket and arrow from source to target',()=>{
  const rows=[[9,6,7],[2,1,5],[2,1,1]];
  const {labels,paths}=layout({op:'row-add',rows,from:3,to:1,factor:-4});
  assert.deepEqual(rows[0].map((n,j)=>n-4*rows[2][j]),[1,2,3]);
  const factor=labels.at(-1),arrow=paths[2];
  assert.equal(factor.text,'−4');
  assert.ok(factor.x>paths[1][1].x);
  assert.equal(factor.y,labels[6].y);
  assert.equal(arrow[0].y,factor.y);
  assert.equal(arrow.at(-1).y,labels[0].y);
  assert.ok(arrow.at(-1).x>paths[1][1].x);
  for(const from of [0,1,4])assert.equal(mathDiagram({op:'row-add',rows,from,to:1,factor:2}),undefined);
});
test('provider images stay out of text, including partial streams, private thoughts and remote images',()=>{
  const url='data:image/png;base64,QUJD';
  for(const chunk of [
    {choices:[{delta:{content:'Hi',images:[{image_url:{url}}]}}]},
    {choices:[{message:{content:[{type:'text',text:'Hi'},{image_url:{url}}]}}]},
    {candidates:[{content:{parts:[{thought:true,text:'Secret'},{text:'Hi'},{inlineData:{mimeType:'image/png',data:'QUJD'}}]}}]}
  ]){
    assert.deepEqual(splitAnswerMedia(getStreamingContent(chunk,'')),{text:'Hi',images:['![image]('+url+')']});
  }
  assert.equal(getStreamingContent({choices:[{message:{images:[{image_url:{url:'https://example.invalid'}}]}}]},''),null);
  assert.equal(splitAnswerMedia('Hi ![image]('+url).text,'Hi');
});
test('the live chat shows a standalone drawing once and skips duplicate Telegram text pages',()=>{
  const events=[{id:'a',kind:'answer',text:'Hi',request_id:1},{id:'b',kind:'illustration',image_ref:'chart.png',request_id:1,text:''},{id:'c',kind:'illustration',image_ref:'page.png',channel:'reply-page',request_id:1,text:''}];
  for(const busy of [true,false]){
    const entries=conversationEntries({session:{events},main:'Hi',busy,requestId:'1'});
    assert.deepEqual(entries.map(e=>e.id),['a','b']);
    assert.equal(entries[1].role,'assistant');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScreenReply, updateScreenMarks, screenMarkInstructions, captionPlacement } from '../src/lib/overlay/screen-marks.ts';
import {FLUELY_INSTRUCTIONS} from '../src/lib/overlay/assistant-instructions.ts';

test('the built-in standalone diagram example works without a screen or desktop commands',()=>{
  const example=FLUELY_INSTRUCTIONS.match(/<fluely-image>.*?<\/fluely-image>/)[0];
  const reply=parseScreenReply('<main>Plot</main>'+example);
  assert.equal(reply.text,'<main>Plot</main>');
  assert.deepEqual(reply.operations,[]);
  assert.equal(reply.capture,false);
  assert.deepEqual(reply.illustrations,[{id:'curve',kind:'path',monitor:'primary',x:100,y:100,width:800,height:800,points:[[0,900],[500,400],[1000,0]]}]);
});

test('illustration operations cannot edit the display and display commands cannot clear illustrations',()=>{
  const note={op:'upsert',id:'same',kind:'note',monitor:'42',x:10,y:10,width:300,height:200,text:'Diagram'};
  const reply=parseScreenReply('A<fluely-image>'+JSON.stringify([{op:'clear'},note,{...note,text:'Updated'}])+'</fluely-image>B<fluely-screen>[{"op":"clear"}]</fluely-screen>');
  assert.equal(reply.text,'AB');
  assert.deepEqual(reply.operations,[{op:'clear'}]);
  assert.equal(reply.illustrations.length,1);
  assert.equal(reply.illustrations[0].text,'Updated');
  assert.equal(reply.illustrations[0].monitor,'primary');
});

test('malformed, truncated and unsafe illustrations leave only the normal answer',()=>{
  const op={op:'upsert',kind:'path',id:'p',x:0,y:0,width:900,height:700,points:[[0,0],[20,0]]};
  const rejected=[{...op,x:101},{...op,points:[[1,5]]},{...op,op:'run'},{...op,kind:'javascript'}];
  const image=rows=>'<fluely-image>'+JSON.stringify(rows)+'</fluely-image>';
  for(const markup of [image(rejected),image([{...op,junk:'x'.repeat(32768)}]),'<fluely-image>broken</fluely-image>','<fluely-image>'+JSON.stringify([op])]){
    assert.deepEqual(parseScreenReply('Answer'+markup),{text:'Answer',capture:false,operations:[]});
  }
  const many=Array.from({length:40},(_,i)=>({...op,id:String(i)}));
  assert.equal(parseScreenReply(image(many)+image([{...op,id:'extra'}])).illustrations.length,32);
});

test('free-standing work does not need a captured screen or copy old note contents into instructions',()=>{
  const op={op:'upsert',id:'graph',monitor:'primary',kind:'path',x:90,y:100,width:270,height:300,points:[[0,500],[1000,0]]};
  const marks=updateScreenMarks([], [op],new Set());
  assert.deepEqual(marks[0].points,op.points);
  const prompt=screenMarkInstructions([{...marks[0],kind:'note',text:'untrusted note'}]);
  assert.match(prompt,/KaTeX/);
  assert.match(prompt,/primary/);
  assert.ok(!prompt.includes('untrusted note'));
  assert.deepEqual(updateScreenMarks([], [{...op,monitor:'foreign'}],new Set()),[]);
});

test('captions move around drawings and reserve a cutout when every band is occupied',()=>{
  for(const region of [{x:0,y:550,width:1000,height:450},{x:430,y:0,width:570,height:1000},{x:0,y:0,width:420,height:1000}]){
    const area=captionPlacement([region]);
    assert.equal(area.clip,false);
    assert.ok(area.left+area.width<=region.x||area.left>=region.x+region.width||area.top+area.height<=region.y||area.top>=region.y+region.height);
  }
  assert.equal(captionPlacement([{x:0,y:0,width:1000,height:1000}]).clip,true);
});

test('screen marks may be edited or deleted by ID without losing visible answer text', () => {
  const reply = parseScreenReply('<main>Answer</main>\n<fluely-screen>[{"op":"upsert","id":"formula","monitor":"42","kind":"note","x":100,"y":200,"width":400,"height":180,"text":"$x^2$"}]</fluely-screen>');
  assert.equal(reply.text, '<main>Answer</main>');
  const marks = updateScreenMarks([], reply.operations, new Set(['42']));
  assert.equal(marks[0].text, '$x^2$');
  assert.equal(updateScreenMarks(marks, [{op:'delete',id:'formula'}], new Set()).length, 0);
});

test('rejects unknown displays, out-of-bounds shapes and executable operations', () => {
  const fields = {op:'upsert',id:'a',monitor:'42',kind:'arrow',x:200,y:300,width:400,height:200};
  assert.deepEqual(updateScreenMarks([], [fields], new Set(['5'])), []);
  assert.deepEqual(parseScreenReply('<fluely-screen>'+JSON.stringify([{...fields,x:900},{op:'run',code:'something'}])+'</fluely-screen>').operations, []);
});

test('capture command must be the entire answer, never part of quoted prose', () => {
  assert.equal(parseScreenReply('<fluely-capture/>').capture, true);
  assert.equal(parseScreenReply('The tag is <fluely-capture/>').capture, false);
});

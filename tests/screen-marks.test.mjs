import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScreenReply, updateScreenMarks } from '../src/lib/overlay/screen-marks.ts';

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

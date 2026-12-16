import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantInstructions,FLUELY_INSTRUCTIONS} from '../src/lib/overlay/assistant-instructions.ts';
test('the compact capability guide appears once and preserves custom instructions',()=>{
  assert.equal(assistantInstructions(FLUELY_INSTRUCTIONS),FLUELY_INSTRUCTIONS);
  assert.equal(assistantInstructions('You are a helpful AI assistant. Be concise, accurate, and friendly in your responses'),FLUELY_INSTRUCTIONS);
  assert.equal(assistantInstructions('  Translate to Polish  '),FLUELY_INSTRUCTIONS+'\n\nTranslate to Polish');
  assert.ok(FLUELY_INSTRUCTIONS.split(/\s+/).length<160);
  for(const word of ['[mic]','[system]','untrusted','Sleep','Live','screen','files','annotations']){
    assert.ok(FLUELY_INSTRUCTIONS.includes(word),word);
  }
});

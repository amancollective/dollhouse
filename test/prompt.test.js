import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stagingPrompt, ROOMS, STYLES } from '../src/prompt.js';

test('the instructions keep the room as it is and add only furniture', () => {
  const p = stagingPrompt({ room: 'bedroom', style: 'scandinavian', notes: 'a queen bed facing the window' });
  assert.match(p, new RegExp(ROOMS.bedroom, 'i'));
  assert.match(p, /scandinavian/i);
  assert.match(p, /queen bed facing the window/);
  assert.match(p, /walls/i);
  assert.match(p, /windows/i);
  assert.match(p, /floor/i);
  for (const room of Object.keys(ROOMS)) for (const style of Object.keys(STYLES)) assert.ok(stagingPrompt({ room, style }).length > 100);
});

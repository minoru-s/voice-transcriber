import assert from 'node:assert/strict';
import test from 'node:test';
import { clock, format } from '../src/format.js';
const rows = [
  {text:' 日本語です。',start:0.123,end:2.435},
  {text:'  ',start:4,end:5},
  {text:'This is\n\na test. ',start:3599.9998,end:3601.251},
];

test('elapsed and subtitle times carry across hours', () => {
  assert.equal(clock(3599.999), '00:59:59');
  assert.equal(clock(3600), '01:00:00');
  assert.equal(clock(365400), '101:30:00');
  assert.equal(format(rows,'srt'), [
    '1','00:00:00,123 --> 00:00:02,435','日本語です。','',
    '2','01:00:00,000 --> 01:00:01,251','This is','a test.',
  ].join('\n'));
});

test('exports keep line breaks, skip cleared segments and use the edited text', () => {
  assert.equal(format(rows), '日本語です。\nThis is\n\na test.');
  assert.equal(format(rows,'time'),'[00:00:00] 日本語です。\n[00:59:59] This is\n\na test.');
  assert.equal(format([], 'srt'),'');
});

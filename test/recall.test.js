import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createAquarium } from '../reference/aquarium.js';
import { createKeywordIndex, recallTurn } from '../reference/recall.js';

const day = (n) => `2026-01-${String(n).padStart(2, '0')}T10:00:00Z`;
const asOf = day(20);
const msg = (id, date, text, role = 'user') => ({ id, at: day(date), text, role });

function withAquarium(t) {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(new URL('../reference/schema.sql', import.meta.url), 'utf8'));
  t.after(() => db.close());
  return createAquarium(db);
}

test('current fish and trace surface by written cues; unrelated and empty turns stay quiet', (t) => {
  const aquarium = withAquarium(t);
  const fish = aquarium.writeFish({ title: '纸雕', body: '想试试剪影。', recallCues: ['剪影练习'] });
  const trace = aquarium.writeTrace({
    title: '先找参照', body: '理解变了。', recallCues: ['留一张对照'],
    links: [{ sourceType: 'conversation', sourceId: 'demo-a' }],
  });
  const run = (userText) => recallTurn({ aquarium, userText });
  assert.equal(run('再做剪影练习吧')[0]?.entryId, fish.id);
  assert.equal(run('记得留一张对照')[0]?.type, 'trace');
  assert.equal(run('记得留一张对照')[0]?.entryId, trace.id);
  assert.deepEqual(run('门锁了吗'), []);
  assert.deepEqual(run(''), []);
  const newer = aquarium.revise(fish.id, { recallCues: ['换一种纸'] });
  assert.deepEqual(aquarium.read(fish.id).recallCues, ['剪影练习']);
  assert.deepEqual(run('再做剪影练习吧'), []);
  assert.equal(run('要换一种纸吗')[0]?.entryId, newer.id);
  const inherited = aquarium.revise(newer.id, { body: '更新。' });
  assert.equal(run('要换一种纸吗')[0]?.entryId, inherited.id);
  aquarium.revise(inherited.id, { recallCues: [] });
  assert.deepEqual(run('要换一种纸吗'), []);
});

test('written cues follow the public contract: at most three, at most 30 JS characters, and blanks are ignored', (t) => {
  const aquarium = withAquarium(t);
  const fish = aquarium.writeFish({
    title: '反复听一首歌',
    body: '还在想为什么会把同一首歌听成背景。',
    recallCues: [' 为什么反复听这首歌 ', '', '这种音乐为什么让人安心', '熟悉的旋律'],
  });
  assert.deepEqual(fish.recallCues, ['为什么反复听这首歌', '熟悉的旋律', '这种音乐为什么让人安心']);
  assert.throws(() => aquarium.writeFish({
    title: '过多线索', body: '不应写入。', recallCues: ['一', '二', '三', '四'],
  }), /invalid_recall_cues/);
  assert.throws(() => aquarium.writeFish({
    title: '过长线索', body: '不应写入。', recallCues: ['a'.repeat(31)],
  }), /invalid_recall_cues/);
});

test('return at most one bounded memory preview and respect Latin cue boundaries', (t) => {
  const aquarium = withAquarium(t);
  aquarium.writeFish({ title: 'A', body: '🪷'.repeat(200), recallCues: ['art'] });
  aquarium.writeFish({ title: 'B', body: 'Look at the little frame.', recallCues: ['picture frame'] });
  const run = (userText) => recallTurn({ aquarium, userText });
  assert.deepEqual(run('A party'), []);
  assert.equal([...run('art')[0].preview].length, 120);
  assert.equal(run('art and picture frame').length, 1);
  assert.equal(run('art and picture frame')[0].title, 'B');
});

test('rare word points to the most recent past original, without displaying its text', () => {
  const index = createKeywordIndex([
    msg('past', 11, '火山、火山。'), msg('older', 3, '火山。'),
    msg('assistant', 16, '火山，展览。', 'assistant'),
    msg('future', 21, '火山。'),
  ]);
  const result = recallTurn({ keywordIndex: index, userText: '还记得火山吗', asOf });
  assert.deepEqual(result, [{
    type: 'keyword', kind: 'rare', word: '火山', day: '2026-01-11', count: 1, sourceId: 'past',
  }]);
  assert.equal(index.readOriginal('past')?.text, '火山、火山。');
  assert.equal(index.readOriginal('missing'), null);
  assert.deepEqual(recallTurn({ keywordIndex: index, userText: '展览', asOf }), []);
  assert.deepEqual(recallTurn({ keywordIndex: index, userText: '', asOf }), []);
});

test('recent burst is a hot hint and a different index cannot read the original', () => {
  const index = createKeywordIndex([
    msg('a', 18, 'pottery'), msg('b', 19, 'pottery'), msg('c', 19, 'pottery'), msg('old', 3, 'pottery'),
  ]);
  assert.deepEqual(recallTurn({ keywordIndex: index, userText: 'Pottery?', asOf }), [{
    type: 'keyword', kind: 'hot', word: 'pottery', count: 2, day: '2026-01-19', sourceId: 'b',
  }]);
  const separate = createKeywordIndex([]);
  assert.equal(separate.readOriginal('b'), null);
  assert.deepEqual(recallTurn({ keywordIndex: separate, userText: 'Pottery?', asOf }), []);
});

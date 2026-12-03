import fs from 'node:fs';
import Database from 'better-sqlite3';
import { createAquarium } from './aquarium.js';
import { createKeywordIndex, recallTurn } from './recall.js';

// Made-up dialogue; never loaded from a chat export or a database on disk.
const messages = [
  { id: 'demo-1', role: 'user', text: '我想试试做陶瓷，先捏一只小碟子。', at: '2026-01-03T10:00:00Z' },
  { id: 'demo-2', role: 'assistant', text: '可以先留一张对照。', at: '2026-01-03T10:01:00Z' },
];
const db = new Database(':memory:');
db.exec(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
const aquarium = createAquarium(db);
aquarium.writeFish({
  title: '做一只陶瓷碟',
  body: '还没试过，想看看薄泥片能不能保持形状。',
  recallCues: ['陶瓷'],
  links: [{ sourceType: 'conversation', sourceId: 'demo-1' }],
});
aquarium.writeTrace({
  title: '先从一张对照开始',
  body: '先留一片原样的泥片，再比较不同处理的结果。',
  recallCues: ['留一张对照'],
  links: [{ sourceType: 'conversation', sourceId: 'demo-2' }],
});

const keywordIndex = createKeywordIndex(messages);
const run = (userText) => recallTurn({ aquarium, keywordIndex, userText, asOf: '2026-01-20T00:00:00Z' });
const byTopic = run('还记得陶瓷吗？');
const original = byTopic.find((cue) => cue.type === 'keyword');

console.log(JSON.stringify({
  related: byTopic,
  trace: run('这次也留一张对照吧。'),
  unrelated: run('门口的灯关了吗？'),
  wakeWithoutUserMessage: run(''),
  readOriginalOnDemand: original ? keywordIndex.readOriginal(original.sourceId) : null,
}, null, 2));
db.close();

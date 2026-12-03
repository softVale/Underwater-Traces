import Database from 'better-sqlite3';
import { createHearthRecall } from './hearth-recall.js';

const db = new Database(':memory:');
let now = Date.parse('2026-03-20T12:00:00Z');
const sources = {
  message: [
    { id: 'm1', author: 'demo-user', role: 'user', at: '2026-03-01T12:00:00Z', text: '做陶瓷时，薄边先留一个样品。' },
    { id: 'm2', role: 'user', at: '2026-03-17T12:00:00Z', text: '有点担心，也有点紧张。' },
    { id: 'm3', role: 'user', at: '2026-03-18T12:00:00Z', text: '今天还是有点担心。' },
  ],
  memory: [{ id: 'summary1', at: '2026-03-04T12:00:00Z', title: '陶瓷样品', summary: '薄边留对照样品。', isSummary: true,
    status: 'live', indexKind: 'index', autoSurface: true, retrievalMode: 'eligible' }],
  trace: [{ id: 'trace1', at: '2026-03-03T12:00:00Z', title: '先试样再定形', status: 'current', cues: ['陶瓷样品'], text: '先比较样品再判断。' }],
  fish: [{ id: 'fish1', rootId: 'fish-root1', at: '2026-02-01T12:00:00Z', title: '薄边的形状', status: 'current',
    cues: ['陶瓷薄边'], text: '想试试手捏和模具会不会留下不同的边。' }],
};
const recall = createHearthRecall(db, { scope: 'offline-demo', sources, clock: () => now, random: () => 0 });
const turn = { conversationId: 'demo-conversation', userText: '还记得陶瓷样品和陶瓷薄边吗？' };
const shadow = recall.prepare(turn);
const live = recall.prepare({ ...turn, mode: 'live' });
const delivered = recall.confirmDelivered(live);
const inCooldown = recall.prepare({ ...turn, mode: 'live' });

now += 3 * 86_400_000;
const wake = recall.prepare({ conversationId: 'demo-conversation', mode: 'live', wake: {
  slot: 'scheduled-demo-1', lastUserAt: now - 30 * 60_000, latestUserText: '刚看完一篇文章。',
} });
console.log(JSON.stringify({
  search: recall.search({ query: '陶瓷', limit: 4 }),
  shadow,
  live,
  delivered,
  inCooldown,
  wake,
  originalOnDemand: recall.readSource('message', 'm1'),
}, null, 2));
db.close();

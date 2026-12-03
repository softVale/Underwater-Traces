import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHearthRecall, selectCandidates } from '../reference/hearth-recall.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-03-20T12:00:00Z');
const at = (days) => new Date(NOW - days * DAY).toISOString();
function setup(t, sources = {}, random = () => 0) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  let now = NOW;
  const options = { scope: 'fixture', sources, clock: () => now, random };
  return { db, engine: createHearthRecall(db, options), options, advance: (ms) => now += ms };
}
const during = { conversationId: 'c', mode: 'live' };
const msg = (id, days, text, role = 'user') => ({ id, at: at(days), text, role });

test('multi-source search rotates before sorting, preserves provenance and excludes obsolete rows', (t) => {
  const { engine } = setup(t, {
    message: [msg('m1', 1, '火山'), msg('m2', 2, '火山')],
    trace: [
      { id: 'old', at: at(0), title: '火山', status: 'superseded' },
      { id: 'trace', at: at(8), title: '火山', author: 'demo', isSummary: true },
    ],
  });
  const hits = engine.search({ query: '火山', limit: 2 });
  assert.deepEqual(hits.map((x) => x.id), ['m1', 'trace']);
  assert.equal(hits[1].isSummary, true);
  assert.equal(hits[1].author, 'demo');
  assert.equal(engine.readSource('message', 'm1').text, '火山');
  assert.equal(engine.readSource('message', 'trace'), null);
});

test('selection applies usefulness, category caps and stop rules before injection', () => {
  const input = (id, category, patch = {}) => ({
    id, source: id, category, relevance: 0.9, confidence: 0.8, importance: 0.6, freshness: 1, ...patch,
  });
  const pool = [input('u1', 'understanding'), input('u2', 'understanding'), input('u3', 'understanding'),
    input('weak', 'understanding', { lowConfidence: true }), input('p', 'perception'), input('m', 'motivation')];
  const result = selectCandidates(pool, { text: '想聊聊吗？' });
  assert.deepEqual(result.selected.map((x) => x.id), ['u1', 'u2', 'p']);
  assert.ok(result.rejected.some((x) => x.id === 'u3' && x.reason === 'quota_full'));
  assert.ok(result.rejected.some((x) => x.id === 'weak' && x.reason === 'low_confidence'));
  for (const [text, state, recentlyOffered, reason] of [
    ['晚安', 'normal', false, 'closing_message'],
    ['想说说吗', 'busy', false, 'brake_state'],
    ['想说说吗', 'normal', true, 'recent_offered_cooldown'],
  ]) assert.equal(selectCandidates([input('m', 'motivation')], { text, state, recentlyOffered }).rejected[0].reason, reason);
});

test('shadow and unconfirmed turns spend no cooldown; trace and fish persist using different keys and windows', (t) => {
  const { engine, db, advance, options } = setup(t, {
    trace: [{ id: 'trace', title: '先试样', cues: ['陶瓷样品'], status: 'current', at: at(8) }],
    fish: [{ id: 'fish-v2', rootId: 'fish-root', title: '薄边', cues: ['陶瓷样品'], status: 'current', at: at(8) }],
  });
  const optionsForTurn = { ...during, userText: '陶瓷样品' };
  const shadow = engine.prepare({ ...optionsForTurn, mode: 'shadow' });
  assert.equal(shadow.selected.length, 2);
  assert.equal(shadow.injection, null);
  assert.equal(engine.confirmDelivered(shadow), false);
  assert.equal(engine.prepare(optionsForTurn).selected.length, 2);
  const delivered = engine.prepare(optionsForTurn);
  assert.deepEqual(delivered.selected.map((x) => x.source), ['trace', 'fish']);
  assert.equal(delivered.selected[1].id, 'fish-root');
  assert.equal(delivered.selected[1].entryId, 'fish-v2');
  assert.equal(engine.confirmDelivered(delivered), true);
  assert.equal(engine.confirmDelivered(delivered), false);
  const afterRestart = createHearthRecall(db, options);
  assert.deepEqual(afterRestart.prepare(optionsForTurn).selected, []);
  advance(DAY);
  assert.deepEqual(afterRestart.prepare(optionsForTurn).selected.map((x) => x.source), ['trace']);
  advance(DAY);
  assert.equal(afterRestart.prepare(optionsForTurn).selected.length, 2);
});

test('legacy and index candidates deduplicate; lookup-only and conflicting old plans stay out', (t) => {
  const base = { id: 'plan', title: '陶瓷计划', summary: '周五做陶瓷。', status: 'live', autoSurface: true,
    indexKind: 'index', retrievalMode: 'eligible', kind: 'plan' };
  const { engine } = setup(t, { memory: [
    base, { ...base, indexKind: 'legacy', retrievalMode: 'strong_match' },
    { ...base, id: 'hidden', retrievalMode: 'lookup_only' },
  ] });
  const result = engine.prepare({ ...during, userText: '陶瓷计划' });
  assert.deepEqual(result.selected.map((x) => x.id), ['plan']);
  assert.equal(engine.confirmDelivered(result), true);
  assert.deepEqual(engine.prepare({ ...during, userText: '陶瓷计划' }).selected, []);
  assert.equal(engine.prepare({ ...during, conversationId: 'other', userText: '陶瓷计划' }).selected.length, 1);
  assert.deepEqual(engine.prepare({ ...during, conversationId: 'other', userText: '陶瓷计划已经取消' }).selected, []);
});

test('wake gates do not synthesize user keywords, allow a dormant visit, and cap a busy hour', (t) => {
  const { engine } = setup(t, { message: [msg('m1', 6, '火山')], fish: [
    { id: 'd', rootId: 'root', title: '石雕', text: '不知道会不会继续。', status: 'current', at: at(35) },
  ] });
  const wake = (slot, patch = {}, extras = {}) => engine.prepare({ ...during,
    wake: { slot, lastUserAt: NOW - 20 * 60_000, reason: '火山', ...patch }, ...extras });
  assert.equal(wake('1', { dnd: true }).blocked, 'do_not_disturb');
  assert.equal(wake('1', { lastUserAt: NOW - DAY }).blocked, 'no_reply_3h');
  assert.equal(wake('1', { lastUserAt: NOW - 1 }).blocked, 'active_chat');
  assert.equal(wake('1', {}, { mode: 'shadow' }).blocked, 'shadow_no_wake');
  const a = wake('1');
  assert.deepEqual(a.selected.map((x) => x.reason), ['revisit_dormant']);
  assert.equal(engine.confirmDelivered(a), true);
  assert.equal(wake('1').blocked, 'slot_already_claimed');
  assert.deepEqual(wake('2').selected, []);
  assert.equal(wake('3').blocked, 'hourly_limit_2');
});

test('temperature is bounded, ignores assistant words and recurs only after a day', (t) => {
  const sources = { message: [
    msg('1', 1, '担心。担心。'), msg('2', 1, '紧张。'), msg('3', 2, '担心。'),
    msg('4', 1, '开心。高兴。快乐。', 'assistant'), msg('5', 8, '乏力。疲惫。没劲。'),
  ] };
  const { engine, advance } = setup(t, sources);
  const first = engine.prepare(during);
  assert.match(first.injection.temperature, /担心（3 次词命中）/);
  assert.doesNotMatch(first.injection.temperature, /开心|疲惫/);
  assert.equal(engine.confirmDelivered(first), true);
  assert.equal(engine.prepare(during).injection, null);
  advance(DAY);
  assert.match(engine.prepare(during).injection.temperature, /担心/);
});

test('keyword cues spend their 12h per-conversation cooldown only after confirmed delivery', (t) => {
  const { engine, advance } = setup(t, { message: [msg('old', 10, '火山')] });
  const turn = { ...during, userText: '又说到火山了' };
  const first = engine.prepare(turn);
  assert.equal(first.selected.some((x) => x.source === 'keyword' && x.keywordWord === '火山'), true);
  assert.equal(engine.prepare(turn).selected.some((x) => x.source === 'keyword'), true, '未确认不消耗冷却');
  assert.equal(engine.confirmDelivered(first), true);
  assert.equal(engine.prepare(turn).selected.some((x) => x.source === 'keyword'), false);
  assert.equal(engine.prepare({ ...turn, conversationId: 'other' }).selected.some((x) => x.source === 'keyword'), true);
  advance(12 * 3_600_000);
  assert.equal(engine.prepare(turn).selected.some((x) => x.source === 'keyword'), true);
});

test('wake slot gate, new-fish path and dormant-to-weak revisit are distinct', (t) => {
  const rolls = [0.2, 0, 0, 0, 0, 0, 0];
  const { engine, advance } = setup(t, { fish: [
    { id: 'old', title: '旧观察', text: '偶尔想看看。', status: 'current', at: at(35) },
    { id: 'fresh', title: '新观察', text: '刚冒出的小问题。', status: 'current', at: at(3) },
  ] }, () => rolls.shift() ?? 0);
  let time = NOW;
  const wake = (slot) => engine.prepare({ ...during, wake: { slot, lastUserAt: time - 20 * 60_000 } });
  assert.deepEqual(wake('closed-gate').selected, []);
  const dormant = wake('first');
  assert.equal(dormant.selected[0].reason, 'revisit_dormant');
  assert.equal(engine.confirmDelivered(dormant), true);
  time = advance(3_600_000);
  const fresh = wake('new');
  assert.equal(fresh.selected[0].reason, 'revisit_new');
  assert.equal(engine.confirmDelivered(fresh), true);
  time = advance(2 * DAY);
  assert.equal(wake('weak').selected[0].reason, 'revisit_weak');
});

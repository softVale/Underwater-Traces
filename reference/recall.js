// An offline, single-dataset reference. The caller supplies already-scoped data.
const DAY = 86_400_000;
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const stops = new Set(['the', 'and', 'for', 'with', 'about', 'this', 'that', 'what', 'when', 'today',
  '我们', '你们', '他们', '今天', '昨天', '什么', '怎么', '一下', '那个', '这个']);

function normalize(text) {
  return String(text ?? '').normalize('NFKC').toLowerCase().trim();
}

function words(text) {
  return new Set([...segmenter.segment(normalize(text))]
    .filter(({ segment, isWordLike }) => isWordLike && /\p{L}/u.test(segment)
      && segment.length >= 2 && segment.length <= 40 && !stops.has(segment))
    .map(({ segment }) => segment));
}

function utcDay(time) {
  return Math.floor(time / DAY);
}

export function createKeywordIndex(messages) {
  const originals = new Map();
  const index = new Map();
  for (const { id, role, text, at } of messages) {
    const time = Date.parse(at);
    if (typeof id !== 'string' || !id.trim() || originals.has(id)
        || !Number.isFinite(time) || !['user', 'assistant'].includes(role)
        || typeof text !== 'string') throw new Error('invalid_source_message');
    const original = { id, role, text, at };
    originals.set(id, original);
    // Assistant text remains available by source ID but cannot trigger a user-word cue.
    if (role !== 'user') continue;
    for (const word of words(text)) {
      if (!index.has(word)) index.set(word, []);
      index.get(word).push({ id, time });
    }
  }

  return {
    readOriginal(id) {
      const original = originals.get(id);
      return original ? { ...original } : null;
    },
    hint(userText, asOf = new Date()) {
      const now = new Date(asOf).getTime();
      if (!Number.isFinite(now)) throw new Error('invalid_recall_time');
      const today = utcDay(now);
      const candidates = [];
      for (const word of words(userText)) {
        const hits = (index.get(word) ?? [])
          .filter(({ time }) => time < now && utcDay(time) >= today - 89);
        const days = new Set(hits.map(({ time }) => utcDay(time)));
        if (!hits.length || days.size > 20) continue;
        const recent = hits.filter(({ time }) => utcDay(time) >= today - 2).length;
        const older = hits.length - recent;
        const hot = recent >= 3 && recent / 3 >= 2 * older / 87;
        if (!hot && !older) continue;
        const matching = hits.filter(({ time }) => hot || utcDay(time) < today - 2);
        const latest = matching.reduce((a, b) => b.time > a.time
          || (b.time === a.time && b.id < a.id) ? b : a);
        candidates.push({
          kind: hot ? 'hot' : 'rare',
          word,
          day: new Date(latest.time).toISOString().slice(0, 10),
          count: hits.filter(({ time }) => utcDay(time) === utcDay(latest.time)).length,
          sourceId: latest.id,
          days: days.size,
          time: latest.time,
        });
      }
      // Prefer a distinctive historical clue; recency breaks ties. Return at most one.
      candidates.sort((a, b) => Number(a.kind === 'hot') - Number(b.kind === 'hot')
        || a.days - b.days || b.time - a.time || (a.word < b.word ? -1 : 1));
      const best = candidates[0];
      if (!best) return null;
      const { kind, word, day, count, sourceId } = best;
      return { kind, word, day, count, sourceId };
    },
  };
}

// No user utterance means no automatic cue. Candidate previews are not quotations.
export function recallTurn({ aquarium, keywordIndex, userText, asOf } = {}) {
  const text = normalize(userText);
  if (!text) return [];
  const entry = aquarium?.recallByCue(text);
  const hint = keywordIndex?.hint(text, asOf);
  return [
    ...(entry ? [{ type: entry.kind, entryId: entry.id, title: entry.title,
      preview: [...entry.body].slice(0, 120).join('') }] : []),
    ...(hint ? [{ type: 'keyword', ...hint }] : []),
  ];
}

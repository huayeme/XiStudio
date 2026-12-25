export function historyPage(branch, { limit = 20, before, after, around }, convert) {
  const starts = [];
  for (let index = 0; index < branch.length; index++) {
    const entry = branch[index];
    if (entry.type !== 'message') continue;
    const { role, content } = entry.message;
    if (role === 'user' || (!starts.length && role === 'assistant' && content.some(part =>
      part.type === 'toolCall' || (part.type === 'text' && part.text) ||
      (part.type === 'thinking' && !part.redacted && part.thinking)))) {
      starts.push({ id: entry.id, index });
    }
  }
  const cursor = before || after || around;
  const at = cursor ? starts.findIndex(turn => turn.id === cursor) : -1;
  if ((before || after) && at < 0) return null;
  let end = before ? at : starts.length;
  let start = Math.max(0, end - limit);
  if (after) start = at + 1;
  if (around && at >= 0) start = Math.min(start, Math.max(0, at - Math.floor(limit / 2)));
  end = Math.min(end, start + limit);
  const ids = starts.slice(start, end).map(turn => turn.id);
  let first = starts[start]?.index ?? branch.length;
  if (branch[first - 1]?.type === 'custom') first--;
  let last = starts[end]?.index ?? branch.length;
  if (end < starts.length && branch[last - 1]?.type === 'custom') last--;
  return {
    messages: ids.length ? convert(branch.slice(first, last)) : [],
    paging: {
      ids,
      before: start > 0 ? ids[0] ?? null : null,
      after: end < starts.length ? ids.at(-1) ?? null : null,
    },
  };
}

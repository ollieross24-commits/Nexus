// Subsequence match: earlier, tighter and word-start matches score higher. null when not a match.
export function score(query, text) {
  const q = query.toLowerCase(), t = text.toLowerCase();
  const whole = t.indexOf(q);
  if (whole >= 0) return 1000 - whole - t.length / 100 + (whole === 0 || /\W/.test(t[whole - 1]) ? 100 : 0);
  let at = -1, total = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const next = t.indexOf(ch, at + 1);
    if (next < 0) return null;
    total += next === at + 1 ? 8 : next === 0 || /\W/.test(t[next - 1]) ? 6 : 1;
    at = next;
  }
  return total - at / 10;
}

export function rank(query, items, label, limit = 500) {
  const found = [];
  for (const item of items) {
    const s = score(query, label(item));
    if (s !== null) found.push([s, item]);
  }
  return found.sort((a, b) => b[0] - a[0]).slice(0, limit).map((f) => f[1]);
}

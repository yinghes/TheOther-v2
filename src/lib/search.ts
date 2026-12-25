import { pinyin } from 'pinyin-pro';

const cache = new Map<string, { lower: string; full: string; first: string }>();

function indexText(text: string): { lower: string; full: string; first: string } {
  const existing = cache.get(text);
  if (existing) return existing;
  const lower = text.toLowerCase();
  const full = pinyin(text, { toneType: 'none', type: 'string', separator: '' }).toLowerCase();
  const first = pinyin(text, { pattern: 'first', toneType: 'none', type: 'string', separator: '' }).toLowerCase();
  const entry = { lower, full, first };
  if (cache.size > 2000) cache.clear();
  cache.set(text, entry);
  return entry;
}

/**
 * Multi-token fuzzy + Chinese Pinyin + initials matcher.
 * Examples:
 *  - "dk" matches "打卡"
 *  - "daka" matches "打卡"
 *  - "dc json" matches "导出 JSON 备份"
 *  - "dark" matches alias "dark theme"
 */
export function matchQuery(query: string, ...fields: Array<string | undefined | null>): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const tokens = q.split(/\s+/).filter(Boolean);
  const joined = fields.filter(Boolean).join(' ');
  const idx = indexText(joined);

  let score = 0;
  for (const tok of tokens) {
    if (idx.lower.includes(tok)) {
      score += idx.lower.startsWith(tok) ? 10 : 6;
    } else if (idx.first.includes(tok)) {
      score += idx.first.startsWith(tok) ? 8 : 5;
    } else if (idx.full.includes(tok)) {
      score += idx.full.startsWith(tok) ? 7 : 4;
    } else {
      return 0;
    }
  }
  return score;
}

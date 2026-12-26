type PinyinFn = (
  text: string,
  options?: {
    pattern?: 'first' | 'pinyin';
    toneType?: 'none';
    type?: 'string';
    separator?: string;
  }
) => string;

let pinyinFn: PinyinFn | null = null;
let pinyinLoading: Promise<void> | null = null;

const cache = new Map<string, { lower: string; full: string; first: string; hasPinyin: boolean }>();

/**
 * Lazily loads `pinyin-pro` via dynamic import so the dictionary stays out of the initial bundle.
 * Idempotent: resolves immediately if already loaded, and clears the text index cache once ready.
 */
export function preloadPinyin(): Promise<void> {
  if (pinyinFn) return Promise.resolve();
  if (!pinyinLoading) {
    pinyinLoading = import('pinyin-pro')
      .then((mod) => {
        pinyinFn = mod.pinyin as unknown as PinyinFn;
        cache.clear();
      })
      .catch(() => {
        pinyinLoading = null;
      });
  }
  return pinyinLoading;
}

function indexText(text: string): { lower: string; full: string; first: string; hasPinyin: boolean } {
  const existing = cache.get(text);
  if (existing && (existing.hasPinyin || !pinyinFn)) return existing;

  const lower = text.toLowerCase();
  let full = '';
  let first = '';
  let hasPinyin = false;

  if (pinyinFn) {
    full = pinyinFn(text, { toneType: 'none', type: 'string', separator: '' }).toLowerCase();
    first = pinyinFn(text, {
      pattern: 'first',
      toneType: 'none',
      type: 'string',
      separator: '',
    }).toLowerCase();
    hasPinyin = true;
  }

  const entry = { lower, full, first, hasPinyin };
  if (cache.size > 2000) cache.clear();
  cache.set(text, entry);
  return entry;
}

/**
 * Multi-token fuzzy + Chinese Pinyin + initials matcher (always synchronous).
 * While `pinyin-pro` is loading/unloaded, matches case-insensitive substrings and
 * kicks off background `preloadPinyin()` automatically when the query contains ASCII letters.
 *
 * Examples:
 *  - "dk" matches "打卡"
 *  - "daka" matches "打卡"
 *  - "dc json" matches "导出 JSON 备份"
 *  - "dark" matches alias "dark theme"
 */
export function matchQuery(query: string, ...fields: Array<string | undefined | null>): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  if (!pinyinFn && /[a-z]/.test(q)) {
    void preloadPinyin();
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const joined = fields.filter(Boolean).join(' ');
  const idx = indexText(joined);

  let score = 0;
  for (const tok of tokens) {
    if (idx.lower.includes(tok)) {
      score += idx.lower.startsWith(tok) ? 10 : 6;
    } else if (idx.hasPinyin && idx.first.includes(tok)) {
      score += idx.first.startsWith(tok) ? 8 : 5;
    } else if (idx.hasPinyin && idx.full.includes(tok)) {
      score += idx.full.startsWith(tok) ? 7 : 4;
    } else {
      return 0;
    }
  }
  return score;
}

const WORD_SPLIT = /[\s\-–—]+/;

export function splitRankWords(labelLower: string): string[] {
  return labelLower.split(WORD_SPLIT);
}

/**
 * Same ladder as `matchRank`, over pre-lowercased label/words and pre-trimmed lowercase
 * query (for hot loops over thousands of suggestion candidates).
 */
export function matchRankPrecomputed(
  labelLower: string,
  words: readonly string[],
  queryLower: string,
): number | null {
  if (!queryLower) return null;
  if (labelLower === queryLower) return 0;
  if (labelLower.startsWith(queryLower)) return 1;
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(queryLower)) return 2;
  }
  if (labelLower.includes(queryLower)) return 3;
  return null;
}

/**
 * Match quality ladder — lower is better.
 * 0 exact, 1 prefix, 2 word-boundary prefix, 3 contains, null = no match.
 */
export function matchRank(label: string, query: string): number | null {
  const ql = query.trim().toLowerCase();
  if (!ql) return null;
  const ll = label.toLowerCase();
  return matchRankPrecomputed(ll, splitRankWords(ll), ql);
}

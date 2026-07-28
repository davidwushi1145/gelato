let wordSegmenter: Intl.Segmenter | undefined;

function segmentWords(text: string): string[] {
  wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: "word" });
  return Array.from(wordSegmenter.segment(text))
    .filter((segment) => segment.isWordLike)
    .map((segment) => segment.segment);
}

function cjkGrams(text: string): string[] {
  const grams: string[] = [];
  const runs = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? [];
  for (const run of runs) {
    const chars = Array.from(run);
    for (const char of chars) grams.push(char);
    for (let index = 0; index < chars.length - 1; index += 1) {
      grams.push(`${chars[index]}${chars[index + 1]}`);
    }
  }
  return grams;
}

export function tokenizeEvidenceText(value: string): string[] {
  const text = value.toLocaleLowerCase();
  const tokens: string[] = [];
  for (const token of segmentWords(text)) tokens.push(token);
  for (const token of text.match(/[a-z0-9_]+/giu) ?? []) tokens.push(token);
  for (const token of cjkGrams(text)) tokens.push(token);
  return tokens.filter(Boolean);
}

export function scoreTokenOverlap(query: string, text: string): number {
  const queryTokens = new Set(tokenizeEvidenceText(query));
  if (queryTokens.size === 0) return 0;
  const textTokens = new Set(tokenizeEvidenceText(text));
  let matchCount = 0;
  for (const token of queryTokens) {
    if (textTokens.has(token)) matchCount += 1;
  }
  return matchCount / queryTokens.size;
}

/**
 * Fuzzy matching for a note's title and path. It fills in after the full-text
 * hits when a query has a typo or is a quick-open subsequence of a title.
 * A one-character Latin query is left out: as a subsequence it would name
 * almost every note.
 */

interface FieldIndex {
  readonly words: readonly string[];
  readonly compact: string;
  readonly compactCharacters: readonly string[];
}

const WORD = /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu;
const HAN = /\p{Script=Han}/u;
const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/iu;

function normalise(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function wordsOf(text: string): readonly string[] {
  return normalise(text).match(WORD) ?? [];
}

function fieldIndexOf(text: string): FieldIndex {
  const words = wordsOf(text);
  const compact = words.join("");
  return { words, compact, compactCharacters: [...compact] };
}

function queryWords(text: string): readonly string[] {
  const found: string[] = [];
  for (const word of wordsOf(text)) {
    const length = [...word].length;
    if (length < 2 && !HAN.test(word)) continue;
    if (!found.includes(word)) found.push(word);
  }
  return found;
}

function editLimit(leftLength: number, rightLength: number): number {
  const length = Math.min(leftLength, rightLength);
  if (length < 4) return 0;
  if (length < 8) return 1;
  return 2;
}

/**
 * The edit distance when it is at most `max`, otherwise undefined. An adjacent
 * swap counts as one edit, so `opread` is one edit from `operad`.
 */
function editDistanceWithin(a: string, b: string, max: number): number | undefined {
  const left = [...a];
  const right = [...b];
  if (Math.abs(left.length - right.length) > max) return undefined;
  if (left.length === 0) return right.length <= max ? right.length : undefined;
  if (right.length === 0) return left.length <= max ? left.length : undefined;
  let twoBack: number[] | undefined;
  let previous: number[] = [];
  for (let index = 0; index <= right.length; index += 1) previous.push(index);
  for (let i = 1; i <= left.length; i += 1) {
    const current: number[] = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const leftCharacter = left[i - 1] ?? "";
      const rightCharacter = right[j - 1] ?? "";
      const substitution = leftCharacter === rightCharacter ? 0 : 1;
      let value = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + substitution,
      );
      if (
        i > 1 &&
        j > 1 &&
        leftCharacter === (right[j - 2] ?? "") &&
        (left[i - 2] ?? "") === rightCharacter
      ) {
        value = Math.min(value, (twoBack?.[j - 2] ?? 0) + 1);
      }
      current.push(value);
    }
    twoBack = previous;
    previous = current;
  }
  const distance = previous[right.length];
  return distance !== undefined && distance <= max ? distance : undefined;
}

/** A score for letters of `term` appearing in order inside the compact field. */
function subsequenceScore(term: readonly string[], compact: readonly string[]): number | undefined {
  let at = 0;
  let first = -1;
  let last = -1;
  for (const character of term) {
    while (at < compact.length && compact[at] !== character) at += 1;
    if (at >= compact.length) return undefined;
    if (first < 0) first = at;
    last = at;
    at += 1;
  }
  const span = last - first + 1;
  const coverage = term.length / Math.max(1, compact.length);
  const tightness = term.length / Math.max(1, span);
  return 20 + 15 * coverage + 15 * tightness;
}

function termScore(term: string, field: FieldIndex): number {
  const characters = [...term];
  if (field.words.includes(term)) return 100;
  let best = 0;
  if (characters.length >= 2) {
    for (const word of field.words) {
      if (word.startsWith(term)) best = Math.max(best, 90);
    }
  }
  if (HAN.test(term)) {
    if (field.compact.includes(term)) {
      const coverage = characters.length / Math.max(1, field.compactCharacters.length);
      best = Math.max(best, 75 + 15 * coverage);
    }
    const subsequence = subsequenceScore(characters, field.compactCharacters);
    if (subsequence !== undefined) best = Math.max(best, subsequence);
    return best;
  }
  for (const word of field.words) {
    if (HAN.test(word)) continue;
    const wordCharacters = [...word];
    if (word.includes(term)) {
      best = Math.max(best, 75 + 15 * (characters.length / Math.max(1, wordCharacters.length)));
    }
    const limit = editLimit(characters.length, wordCharacters.length);
    if (limit > 0) {
      const distance = editDistanceWithin(term, word, limit);
      if (distance !== undefined && distance !== 0) {
        const similarity = 1 - distance / Math.max(characters.length, wordCharacters.length);
        best = Math.max(best, 35 + 35 * similarity);
      }
    }
    const subsequence = subsequenceScore(characters, wordCharacters);
    if (subsequence !== undefined) best = Math.max(best, subsequence);
  }
  return best;
}

/**
 * The fuzzy score of one note for a query, or undefined when the query does
 * not match its title or path. Every query term must match one of them.
 */
export function fuzzyScore(query: string, title: string, path?: string | undefined): number | undefined {
  const terms = queryWords(query);
  if (terms.length === 0) return undefined;
  const titleIndex = fieldIndexOf(title);
  const pathIndex =
    path === undefined ? undefined : fieldIndexOf(path.replace(MARKDOWN_EXTENSION, ""));
  let total = 0;
  for (const term of terms) {
    const titleScore = termScore(term, titleIndex);
    const pathScore = pathIndex === undefined ? 0 : termScore(term, pathIndex) * 0.75;
    const best = Math.max(titleScore, pathScore);
    if (best <= 0) return undefined;
    total += best;
  }
  let score = total / terms.length;
  const queryCompact = terms.join("");
  if (titleIndex.compact === queryCompact) score += 20;
  else if (titleIndex.compact.startsWith(queryCompact)) score += 10;
  return score;
}

import type {
  AnnotationAnchor,
  AnchorSegment,
  BlockAnchorSegment,
  TextAnchorSegment,
} from '../types';
import { normalizeBlockText } from './blockModel';

/**
 * Shared Anchor matching vocabulary for the two resolution edges:
 * - the rendered Preview model (`anchorResolver`)
 * - the raw-Markdown Source echo (`sourceAnchorLocator`)
 *
 * ADR-0005 scoring lives here so both views agree wherever both can decide.
 * Constants, field parsing, quote occurrence search, context/block scoring,
 * the best-occurrence tie-break, and the block witness are all pure.
 */

export const CONTEXT_WEIGHT = 12;
export const SAME_BLOCK_TEXT_WEIGHT = 400;
export const SAME_TYPE_WEIGHT = 30;
export const HEADING_PREFIX_WEIGHT = 60;
/**
 * Tiny tiebreaker: when the quote and a case-insensitive occurrence score
 * identically (same block, same context), an exact-case occurrence wins.
 * One point cannot outrank any real context/heading signal.
 */
export const EXACT_MATCH_BONUS = 1;

/**
 * Block-witness thresholds (ADR-0005, #50). The chosen occurrence is only
 * accepted when its block is still recognisably the stored block: most of the
 * stored and current tokens survive each other, or the block merely grew or
 * shrank around the quote. Near-copies make an otherwise-accepted anchor
 * ambiguous, so two of them are Outdated rather than guessed.
 */
export const BLOCK_OVERLAP_FLOOR = 0.6;
export const NEAR_COPY_OVERLAP = 0.8;
export const GROWN_CONTAINMENT = 0.95;
export const GROWN_CONTEXT_CHARS = 24;

/**
 * One CJK/Korean character, or a run of letters/digits. Each CJK character is
 * its own token so a CJK paragraph counts overlap per character, matching how
 * Latin text counts per word.
 */
const TOKEN_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[\p{L}\p{N}]+/gu;

function tokenCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const key = match[0].toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Share of `part`'s tokens that `whole` contains (multiset). */
function tokenShare(part: Map<string, number>, whole: Map<string, number>): number {
  let total = 0;
  let kept = 0;
  for (const [key, count] of part) {
    total += count;
    kept += Math.min(count, whole.get(key) ?? 0);
  }
  return total === 0 ? 0 : kept / total;
}

export interface OutdatedResult {
  status: 'outdated';
  /** Text as it was anchored, for the Outdated snapshot. */
  snapshot: string;
}

/** The structural fields both a rendered block and a source block expose. */
export interface ScorableBlock {
  text: string;
  type: string;
  headingPath: string[];
}

export interface ScoredOccurrence<T> {
  candidate: T;
  start: number;
  /** Exclusive end offset. */
  end: number;
  score: number;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function isBlockSegment(segment: unknown): segment is BlockAnchorSegment {
  return (
    isObject(segment) &&
    segment.kind === 'block' &&
    typeof segment.blockHash === 'string' &&
    typeof segment.blockText === 'string' &&
    typeof segment.blockType === 'string' &&
    isStringArray(segment.headingPath)
  );
}

export function isTextSegment(segment: unknown): segment is TextAnchorSegment {
  return (
    isObject(segment) &&
    segment.kind === 'text' &&
    typeof segment.blockHash === 'string' &&
    typeof segment.blockText === 'string' &&
    typeof segment.blockType === 'string' &&
    isStringArray(segment.headingPath) &&
    typeof segment.quote === 'string' &&
    typeof segment.prefix === 'string' &&
    typeof segment.suffix === 'string'
  );
}

export function segmentStringField(segment: unknown, field: string): string {
  if (!isObject(segment)) return '';
  const value = segment[field];
  return typeof value === 'string' ? value : '';
}

export function segmentHeadingPath(segment: unknown): string[] {
  if (!isObject(segment)) return [];
  const value = segment.headingPath;
  return isStringArray(value) ? value : [];
}

/** The text an Anchor segment references: quote first, then block text. */
export function segmentAnchorText(segment: unknown): string | null {
  if (!isObject(segment)) return null;
  if (typeof segment.quote === 'string') return segment.quote;
  if (typeof segment.blockText === 'string') return segment.blockText;
  return null;
}

/**
 * Compact excerpt for every Annotation surface (column, popover, chooser,
 * management table). Quote segments contribute the selected text; block
 * segments contribute the block text.
 */
export function anchorExcerpt(
  anchor: AnnotationAnchor | null | undefined,
  separator = ' … '
): string {
  return (anchor?.segments ?? [])
    .map((segment) => segmentAnchorText(segment))
    .map((text) => text?.trim())
    .filter((text): text is string => Boolean(text))
    .join(separator);
}

export function snapshotFromAnchor(anchor: AnnotationAnchor): string {
  return anchorExcerpt(anchor, '\n\n');
}

export function outdatedFromAnchor(
  anchor: AnnotationAnchor | null | undefined
): OutdatedResult {
  return {
    status: 'outdated',
    snapshot: anchor && Array.isArray(anchor.segments) ? snapshotFromAnchor(anchor) : '',
  };
}

export function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

export function commonSuffixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[left.length - 1 - index] === right[right.length - 1 - index]) {
    index += 1;
  }
  return index;
}

export function headingPrefixLength(left: string[], right: string[]): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/**
 * Boundary whitespace is meaningful here, so excerpts collapse without
 * trimming: the excerpt touching the quote must align with the text's spacing.
 */
export function contextScore(
  text: string,
  quoteStart: number,
  quoteEnd: number,
  prefix: string,
  suffix: string
): number {
  const normalizedPrefix = collapseWhitespace(prefix);
  const normalizedSuffix = collapseWhitespace(suffix);
  if (!normalizedPrefix.trim() && !normalizedSuffix.trim()) return 0;

  const actualPrefix = text.slice(0, quoteStart);
  const actualSuffix = text.slice(quoteEnd);
  return (
    (commonSuffixLength(actualPrefix, normalizedPrefix) +
      commonPrefixLength(actualSuffix, normalizedSuffix)) *
    CONTEXT_WEIGHT
  );
}

/**
 * Content signals only. The stored block hash is deliberately not scored:
 * after an identical block is inserted above, the old hash belongs to the new
 * block, so letting it dominate would silently resolve to the wrong content.
 * Context and heading path outrank it; when they cannot separate two
 * candidates the anchor is ambiguous and becomes Outdated.
 */
export function blockMatchScore(
  candidate: ScorableBlock,
  segment: AnchorSegment
): number {
  let score = 0;
  if (candidate.text === normalizeBlockText(segmentStringField(segment, 'blockText'))) {
    score += SAME_BLOCK_TEXT_WEIGHT;
  }
  if (candidate.type === segmentStringField(segment, 'blockType')) {
    score += SAME_TYPE_WEIGHT;
  }
  score += headingPrefixLength(candidate.headingPath, segmentHeadingPath(segment)) *
    HEADING_PREFIX_WEIGHT;
  return score;
}

/** +1 only when the occurrence's text matches the quote's case exactly. */
export function exactMatchScore(
  text: string,
  quoteStart: number,
  quoteEnd: number,
  quote: string
): number {
  return text.slice(quoteStart, quoteEnd) === quote ? EXACT_MATCH_BONUS : 0;
}

/** The normalized selected text of a text-range segment ('' when absent). */
export function segmentQuote(segment: AnchorSegment): string {
  return normalizeBlockText(segmentStringField(segment, 'quote'));
}

export interface QuoteMatch {
  /** Inclusive character offset in the searched text. */
  start: number;
  /** Exclusive end offset. */
  end: number;
}

/**
 * Exact and case-drifted occurrences are scored together. Returning exact
 * matches alone would discard a case-only edit elsewhere that the stored
 * context clearly identifies (and vice versa). Equal indices are deduped.
 * Quote normalization happens once, here.
 */
export function findQuoteMatches(text: string, quote: string): QuoteMatch[] {
  const needle = normalizeBlockText(quote);
  if (!needle) return [];

  const matches = new Map<number, QuoteMatch>();
  const collect = (haystack: string, target: string): void => {
    let index = haystack.indexOf(target);
    while (index !== -1) {
      matches.set(index, { start: index, end: index + target.length });
      index = haystack.indexOf(target, index + 1);
    }
  };

  collect(text, needle);

  const lowerText = text.toLocaleLowerCase();
  const lowerNeedle = needle.toLocaleLowerCase();
  // Lowercasing must preserve lengths for indices to map back to `text`.
  if (lowerText.length === text.length && lowerNeedle.length === needle.length) {
    collect(lowerText, lowerNeedle);
  }

  return [...matches.values()].sort((left, right) => left.start - right.start);
}

/**
 * Full ADR-0005 score for one quote occurrence: the block's own identity
 * signal (computed once per candidate) plus surrounding context plus the
 * exact-case tiebreak. Both resolution edges use this formula.
 */
export function occurrenceScore(
  blockScore: number,
  text: string,
  match: QuoteMatch,
  segment: AnchorSegment,
  quote: string
): number {
  return (
    blockScore +
    contextScore(
      text,
      match.start,
      match.end,
      segmentStringField(segment, 'prefix'),
      segmentStringField(segment, 'suffix')
    ) +
    exactMatchScore(text, match.start, match.end, quote)
  );
}

/** The stored block text of a text segment, normalized like every block text. */
export function storedBlockText(segment: AnchorSegment): string {
  return normalizeBlockText(segmentStringField(segment, 'blockText'));
}

/** Token overlap of two block texts, counted in both directions. */
export function blockOverlap(left: string, right: string): number {
  const leftCounts = tokenCounts(left);
  const rightCounts = tokenCounts(right);
  return Math.min(tokenShare(leftCounts, rightCounts), tokenShare(rightCounts, leftCounts));
}

/**
 * The selected occurrence is accepted only when its block is still the stored
 * block (ADR-0005). An unchanged block is always supported; otherwise the block
 * must still be recognisably the same — most tokens shared, or merely grown or
 * shrunk around the quote with enough context — before near-copies are allowed
 * to make it ambiguous. Scoring picks the occurrence; this decides if the
 * document still holds the block it was anchored to.
 */
export function occurrenceIsSupported(
  blocks: readonly ScorableBlock[],
  quoteBlocks: readonly ScorableBlock[],
  winner: ScorableBlock,
  segment: AnchorSegment,
  contextChars: number
): boolean {
  const stored = storedBlockText(segment);
  if (winner.text === stored || !stored) return true;

  const storedCounts = tokenCounts(stored);
  const winnerCounts = tokenCounts(winner.text);
  const storedShare = tokenShare(storedCounts, winnerCounts);
  const winnerShare = tokenShare(winnerCounts, storedCounts);
  const overlap = Math.min(storedShare, winnerShare);
  // A pure append or trim: one text contains the other (or nearly does), the
  // block type still matches, and the stored context survives beside the quote.
  const grown =
    (winner.text.includes(stored) ||
      stored.includes(winner.text) ||
      Math.max(storedShare, winnerShare) >= GROWN_CONTAINMENT) &&
    winner.type === segmentStringField(segment, 'blockType') &&
    contextChars >= GROWN_CONTEXT_CHARS;
  if (overlap < BLOCK_OVERLAP_FLOOR && !grown) return false;

  // A near-copy elsewhere means the accepted block is not reliably unique.
  if (!quoteBlocks.some((block) => blockOverlap(block.text, stored) >= NEAR_COPY_OVERLAP)) {
    return true;
  }
  const nearCopies = blocks.filter(
    (block) => block.text !== stored && blockOverlap(block.text, stored) >= NEAR_COPY_OVERLAP
  ).length;
  return nearCopies < 2;
}

/** Stored context characters that agree around one occurrence. */
export function occurrenceContextChars(
  text: string,
  match: QuoteMatch,
  segment: AnchorSegment
): number {
  const score = contextScore(
    text,
    match.start,
    match.end,
    segmentStringField(segment, 'prefix'),
    segmentStringField(segment, 'suffix')
  );
  return Math.floor(score / CONTEXT_WEIGHT);
}

/**
 * Whole-block Anchors resolve only against complete blocks whose text equals
 * the stored block text. Among those, the highest content score wins; equal
 * best scores with different tie keys are ambiguous and resolve to nothing.
 * The tie key is the caller's identity semantics (recomputed block id in the
 * Preview, source line range in the Source echo).
 */
export function selectWholeBlock<C>(
  candidates: readonly C[],
  blockOf: (candidate: C) => ScorableBlock,
  segment: AnchorSegment,
  tieKey: (candidate: C) => string
): C | null {
  const blockText = normalizeBlockText(segmentStringField(segment, 'blockText'));
  if (!blockText) return null;

  const occurrences: ScoredOccurrence<C>[] = [];
  candidates.forEach((candidate, index) => {
    const block = blockOf(candidate);
    if (block.text !== blockText) return;
    occurrences.push({
      candidate,
      start: index,
      end: index + 1,
      score: blockMatchScore(block, segment),
    });
  });

  return selectBestOccurrence(occurrences, (occurrence) => tieKey(occurrence.candidate))
    ?.candidate ?? null;
}

/**
 * Highest score wins. Equal best scores across different tie keys cannot be
 * told apart by content, context, or heading path: never guess (ADR-0005).
 * Within one tie key, document order decides.
 */
export function selectBestOccurrence<T>(
  occurrences: ScoredOccurrence<T>[],
  tieKey: (occurrence: ScoredOccurrence<T>) => string
): ScoredOccurrence<T> | null {
  if (occurrences.length === 0) return null;

  let bestScore = Number.NEGATIVE_INFINITY;
  let top: ScoredOccurrence<T>[] = [];

  for (const occurrence of occurrences) {
    if (occurrence.score > bestScore) {
      bestScore = occurrence.score;
      top = [occurrence];
    } else if (occurrence.score === bestScore) {
      top.push(occurrence);
    }
  }

  const keys = new Set(top.map(tieKey));
  if (keys.size > 1) return null;

  top.sort((left, right) => left.start - right.start);
  return top[0];
}

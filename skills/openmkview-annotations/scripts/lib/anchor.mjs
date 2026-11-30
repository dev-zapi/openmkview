/* Pure Outdated judgment for the omk CLI.
 *
 * This is a port of the test the Source view already makes
 * (frontend/src/utils/sourceAnchorLocator.ts) with the scoring it shares with
 * the Preview resolver (frontend/src/utils/anchorScoring.ts), evaluated on the
 * CLI's own block mirror (lib/markdown.mjs). The Preview remains the surface
 * that decides an Annotation's state; this is the CLI's approximation for an
 * agent that cannot look at the page.
 *
 * No Node APIs, no state. The frontend vitest suite imports this module
 * through scripts/omk.mjs and asserts it agrees with both frontend edges.
 */

import { normalizeBlockText, parseMarkdownBlocks } from './markdown.mjs';

/* The scoring constants are copied verbatim from anchorScoring.ts. They are
 * grouped here so a change on either side is visible in one place. */
export const CONTEXT_WEIGHT = 12;
export const SAME_BLOCK_TEXT_WEIGHT = 400;
export const SAME_TYPE_WEIGHT = 30;
export const HEADING_PREFIX_WEIGHT = 60;
/**
 * Tiny tiebreaker: when the quote and a case-insensitive occurrence score
 * identically (same block, same context), an exact-case occurrence wins.
 */
export const EXACT_MATCH_BONUS = 1;

/* Block-witness thresholds (mirrors anchorScoring.ts; ADR-0005, #50). */
export const BLOCK_OVERLAP_FLOOR = 0.6;
export const NEAR_COPY_OVERLAP = 0.8;
export const GROWN_CONTAINMENT = 0.95;
export const GROWN_CONTEXT_CHARS = 24;

/* One CJK/Korean character, or a run of letters/digits. */
const TOKEN_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[\p{L}\p{N}]+/gu;

/* ------------------------------------------------------------------------- *
 * Segment fields (mirrors anchorScoring.ts)
 * ------------------------------------------------------------------------- */

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function segmentStringField(segment, field) {
  if (!isObject(segment)) return '';
  const value = segment[field];
  return typeof value === 'string' ? value : '';
}

function segmentHeadingPath(segment) {
  if (!isObject(segment)) return [];
  const value = segment.headingPath;
  return isStringArray(value) ? value : [];
}

/** The text an Anchor segment references: quote first, then block text. */
function segmentAnchorText(segment) {
  if (!isObject(segment)) return null;
  if (typeof segment.quote === 'string') return segment.quote;
  if (typeof segment.blockText === 'string') return segment.blockText;
  return null;
}

function segmentQuote(segment) {
  return normalizeBlockText(segmentStringField(segment, 'quote'));
}

/* ------------------------------------------------------------------------- *
 * Scoring (mirrors anchorScoring.ts)
 * ------------------------------------------------------------------------- */

function commonPrefixLength(left, right) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

function commonSuffixLength(left, right) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[left.length - 1 - index] === right[right.length - 1 - index]) {
    index += 1;
  }
  return index;
}

function headingPrefixLength(left, right) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

function collapseWhitespace(text) {
  return text.replace(/\s+/g, ' ');
}

/** Boundary whitespace is meaningful: excerpts collapse without trimming. */
function contextScore(text, quoteStart, quoteEnd, prefix, suffix) {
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
 * block, so letting it dominate would resolve to the wrong content.
 */
function blockMatchScore(candidate, segment) {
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
function exactMatchScore(text, quoteStart, quoteEnd, quote) {
  return text.slice(quoteStart, quoteEnd) === quote ? EXACT_MATCH_BONUS : 0;
}

/**
 * Exact and case-drifted occurrences are scored together. Equal indices are
 * deduped; quote normalization happens once, here.
 */
function findQuoteMatches(text, quote) {
  const needle = normalizeBlockText(quote);
  if (!needle) return [];

  const matches = new Map();
  const collect = (haystack, target) => {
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

/** Full ADR-0005 score for one quote occurrence. */
function occurrenceScore(blockScore, text, match, segment, quote) {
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

function tokenCounts(text) {
  const counts = new Map();
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const key = match[0].toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Share of `part`'s tokens that `whole` contains (multiset). */
function tokenShare(part, whole) {
  let total = 0;
  let kept = 0;
  for (const [key, count] of part) {
    total += count;
    kept += Math.min(count, whole.get(key) ?? 0);
  }
  return total === 0 ? 0 : kept / total;
}

/** The stored block text of a text segment, normalized like every block text. */
function storedBlockText(segment) {
  return normalizeBlockText(segmentStringField(segment, 'blockText'));
}

/** Token overlap of two block texts, counted in both directions. */
function blockOverlap(left, right) {
  const leftCounts = tokenCounts(left);
  const rightCounts = tokenCounts(right);
  return Math.min(tokenShare(leftCounts, rightCounts), tokenShare(rightCounts, leftCounts));
}

/**
 * The selected occurrence is accepted only when its block is still the stored
 * block (mirrors anchorScoring.ts; ADR-0005, #50).
 */
function occurrenceIsSupported(blocks, quoteBlocks, winner, segment, contextChars) {
  const stored = storedBlockText(segment);
  if (winner.text === stored || !stored) return true;

  const storedCounts = tokenCounts(stored);
  const winnerCounts = tokenCounts(winner.text);
  const storedShare = tokenShare(storedCounts, winnerCounts);
  const winnerShare = tokenShare(winnerCounts, storedCounts);
  const overlap = Math.min(storedShare, winnerShare);
  const grown =
    (winner.text.includes(stored) ||
      stored.includes(winner.text) ||
      Math.max(storedShare, winnerShare) >= GROWN_CONTAINMENT) &&
    winner.type === segmentStringField(segment, 'blockType') &&
    contextChars >= GROWN_CONTEXT_CHARS;
  if (overlap < BLOCK_OVERLAP_FLOOR && !grown) return false;

  if (!quoteBlocks.some((block) => blockOverlap(block.text, stored) >= NEAR_COPY_OVERLAP)) {
    return true;
  }
  const nearCopies = blocks.filter(
    (block) => block.text !== stored && blockOverlap(block.text, stored) >= NEAR_COPY_OVERLAP
  ).length;
  return nearCopies < 2;
}

/** Stored context characters that agree around one occurrence. */
function occurrenceContextChars(text, match, segment) {
  return Math.floor(
    contextScore(
      text,
      match.start,
      match.end,
      segmentStringField(segment, 'prefix'),
      segmentStringField(segment, 'suffix')
    ) / CONTEXT_WEIGHT
  );
}

/**
 * Highest score wins. Equal best scores across different tie keys cannot be
 * told apart by content, context, or heading path: never guess (ADR-0005).
 * Within one tie key, document order decides.
 */
function selectBestOccurrence(occurrences, tieKey) {
  if (occurrences.length === 0) return null;

  let bestScore = Number.NEGATIVE_INFINITY;
  let top = [];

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

/**
 * Whole-block Anchors locate only against complete blocks whose text equals
 * the stored block text. The tie key is the block id, as in the Preview
 * resolver: two identical blocks are ambiguous and resolve to nothing.
 */
function selectWholeBlock(blocks, segment) {
  const blockText = normalizeBlockText(segmentStringField(segment, 'blockText'));
  if (!blockText) return null;

  const occurrences = [];
  blocks.forEach((block, index) => {
    if (block.text !== blockText) return;
    occurrences.push({
      candidate: block,
      start: index,
      end: index + 1,
      score: blockMatchScore(block, segment),
    });
  });

  return selectBestOccurrence(occurrences, (occurrence) => occurrence.candidate.id)
    ?.candidate ?? null;
}

/* ------------------------------------------------------------------------- *
 * Location (mirrors sourceAnchorLocator.ts)
 * ------------------------------------------------------------------------- */

function locateTextSegment(blocks, segment) {
  const quote = segmentQuote(segment);
  if (!quote) return false;

  const occurrences = [];

  blocks.forEach((block, index) => {
    const baseScore = blockMatchScore(block, segment);
    for (const match of findQuoteMatches(block.text, quote)) {
      occurrences.push({
        candidate: index,
        start: match.start,
        end: match.end,
        score: occurrenceScore(baseScore, block.text, match, segment, quote),
      });
    }
  });

  // Equal best scores in different blocks never resolve; within one block,
  // document order decides (the block id is the tie key).
  const best = selectBestOccurrence(
    occurrences,
    (occurrence) => blocks[occurrence.candidate].id
  );
  if (!best) return false;

  // The chosen occurrence must still sit in the block it was anchored to; a
  // surviving quote elsewhere is Outdated, not a silent jump (#50).
  const winner = blocks[best.candidate];
  return occurrenceIsSupported(
    blocks,
    occurrences.map((occurrence) => blocks[occurrence.candidate]),
    winner,
    segment,
    occurrenceContextChars(winner.text, best, segment)
  );
}

function locateBlockSegment(blocks, segment) {
  return selectWholeBlock(blocks, segment) !== null;
}

/* ------------------------------------------------------------------------- *
 * Public judgment
 * ------------------------------------------------------------------------- */

/**
 * True when any Anchor segment cannot be located in the parsed block model.
 * Taking parsed blocks lets a caller parse a file once and judge many rows.
 */
export function anchorIsOutdatedInBlocks(blocks, anchor) {
  if (!anchor || !Array.isArray(anchor.segments) || anchor.segments.length === 0) {
    return true;
  }

  for (const segment of anchor.segments) {
    if (!isObject(segment) || !segmentAnchorText(segment)) {
      return true;
    }
    const located =
      segment.kind === 'block'
        ? locateBlockSegment(blocks, segment)
        : segment.kind === 'text'
          ? locateTextSegment(blocks, segment)
          : false;
    if (!located) return true;
  }

  return false;
}

/**
 * True when the Anchor no longer matches `markdown`; false when every segment
 * still locates. The CLI's approximation of the Preview's Outdated state.
 */
export function anchorIsOutdated(markdown, anchor) {
  return anchorIsOutdatedInBlocks(parseMarkdownBlocks(markdown), anchor);
}

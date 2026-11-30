import type { ScorableBlock } from './anchorScoring';

/**
 * A lightweight, block-aware projection of raw Markdown for the Source-view
 * Anchor echo.
 *
 * Blocks mirror the rendered top-level block model: headings (ATX and setext),
 * paragraphs, lists (tight and loose, nested), blockquotes, fenced/indented
 * code, tables, and link reference definitions. Inline decoration is removed
 * the way the renderer's `textContent` removes it: soft/hard breaks add no
 * whitespace, code spans stay verbatim, link labels stay raw, images and tags
 * contribute no text, and emphasis markers survive only when unpaired.
 * Blocks are joined by a boundary sentinel so a quote can never match across a
 * block boundary.
 *
 * The rules below are kept identical to the CLI mirror in
 * skills/openmkview-annotations/scripts/lib/markdown.mjs. On pathological
 * input these constructs can still differ from the Preview:
 * - legacy HTML entities without a trailing semicolon (`&not` resolves as a
 *   named entity in browsers),
 * - HTML tag soup across blank lines (an unclosed `<a>`, or a `</script>` /
 *   `</style>` end tag inside a link label, which the browser's parser mangles),
 * - reference labels the renderer refuses to linkify because of nested or
 *   trailing brackets,
 * - a blank quoted line (`> `) inside a loose list item in a blockquote, where
 *   marked keeps one paragraph across the blank,
 * - tabs: `indentOf` always counts a tab as four columns and `contentIndentOf`
 *   counts a tab after a marker as one space, rather than expanding to the
 *   next tab stop.
 */

export interface SourceBlock extends ScorableBlock {
  /** Per-character source line for `text`. */
  lineOf: number[];
  startLine: number;
  endLine: number;
}

export interface SourceProjection {
  /** Blocks joined by `BOUNDARY`; sentinel characters never match quotes. */
  text: string;
  /** Per-character source line for `text` (sentinel included). */
  lineOf: number[];
  /** Per-character owning block index, or -1 for a boundary. */
  blockOf: number[];
  blocks: SourceBlock[];
  /** Half-open offsets of each block into `text`. */
  blockOffsets: { start: number; end: number }[];
}

const BOUNDARY = '\u0001';

/* -------------------------------------------------------------------------- *
 * Small shared pieces
 * -------------------------------------------------------------------------- */

interface SourceChar {
  ch: string;
  line: number;
}

type Seq = SourceChar[];

interface LogicalLine {
  text: string;
  line: number;
}

interface Piece {
  type: string;
  chars: Seq;
  /** The rendered element starts with whitespace inside its parent. */
  leadingWs: boolean;
  /** The rendered element ends with whitespace inside its parent. */
  trailingWs: boolean;
  startLine: number;
  endLine: number;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  trade: '™',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  deg: '°',
  times: '×',
  divide: '÷',
  plusmn: '±',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  sect: '§',
  para: '¶',
  dagger: '†',
  Dagger: '‡',
  permil: '‰',
  euro: '€',
  pound: '£',
  yen: '¥',
  cent: '¢',
  iexcl: '¡',
  iquest: '¿',
  shy: '­',
};

function isWhitespace(character: string): boolean {
  return /\s/u.test(character);
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const UNICODE_PUNCTUATION = /\p{P}/u;

function isPunctuation(character: string): boolean {
  return ASCII_PUNCTUATION.test(character) || UNICODE_PUNCTUATION.test(character);
}

function toSeq(text: string, line: number): Seq {
  const seq: Seq = [];
  for (const ch of text) seq.push({ ch, line });
  return seq;
}

/**
 * Collapses a raw character stream to whitespace-normalized text, keeping one
 * source line per output character. A collapsed space reports the line of the
 * last whitespace character in its run.
 */
function normalizeSeq(seq: Seq): { text: string; lineOf: number[] } {
  let text = '';
  const lineOf: number[] = [];
  let pendingLine: number | null = null;

  for (const character of seq) {
    if (isWhitespace(character.ch)) {
      if (text.length > 0 && text[text.length - 1] !== ' ') pendingLine = character.line;
      continue;
    }
    if (pendingLine !== null) {
      text += ' ';
      lineOf.push(pendingLine);
      pendingLine = null;
    }
    text += character.ch;
    // `ch` may be a surrogate pair (astral code point): one source line per
    // UTF-16 unit keeps `lineOf` aligned with `text.length`.
    for (let unit = 0; unit < character.ch.length; unit += 1) lineOf.push(character.line);
  }

  return { text, lineOf };
}

/* -------------------------------------------------------------------------- *
 * Inline layer
 *
 * A left-to-right parser over a paragraph's raw characters. Each output
 * character carries the source line it came from, so the projection can keep
 * `lineOf` exact. Blocks (`code`, links, tags, entities, escapes) are handled
 * first, then emphasis delimiter runs are paired in a second pass.
 * -------------------------------------------------------------------------- */

type InlineAtom =
  | { kind: 'text'; ch: string; line: number }
  | { kind: 'break'; line: number }
  | { kind: 'opaque'; chars: Seq }
  | {
      kind: 'delim';
      char: string;
      count: number;
      line: number;
      canOpen: boolean;
      canClose: boolean;
      consumed: number;
    };

function at(seq: Seq, index: number): string | undefined {
  return index < seq.length ? seq[index].ch : undefined;
}

function decodeEntityAt(seq: Seq, index: number): { chars: Seq; next: number } | null {
  const rest = seq
    .slice(index)
    .map((character) => character.ch)
    .join('');
  const match = /^&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/.exec(rest);
  if (!match) return null;
  const body = match[1];
  let decoded: string | null = null;
  if (body.startsWith('#')) {
    const hexadecimal = body[1] === 'x' || body[1] === 'X';
    const value = Number.parseInt(body.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10);
    if (Number.isFinite(value) && value > 0 && value <= 0x10ffff) {
      try {
        decoded = String.fromCodePoint(value);
      } catch {
        decoded = null;
      }
    }
  } else {
    decoded = NAMED_ENTITIES[body] ?? null;
  }
  if (decoded === null) return null;
  return { chars: toSeq(decoded, seq[index].line), next: index + match[0].length };
}

function decodeEntitiesInSeq(seq: Seq): Seq {
  const out: Seq = [];
  let index = 0;
  while (index < seq.length) {
    if (seq[index].ch === '&') {
      const entity = decodeEntityAt(seq, index);
      if (entity) {
        out.push(...entity.chars);
        index = entity.next;
        continue;
      }
    }
    out.push(seq[index]);
    index += 1;
  }
  return out;
}

const AUTOLINK_SCHEME = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\s]*)>/;
const AUTOLINK_EMAIL = /^<([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/;

/** A raw HTML tag (open or close) with an ASCII tag name. */
const HTML_TAG =
  /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/;

function seqText(seq: Seq): string {
  let text = '';
  for (const character of seq) text += character.ch;
  return text;
}

/** Parses one paragraph's raw characters into visible characters. */
function parseInline(seq: Seq, references: Set<string>): Seq {
  const atoms: InlineAtom[] = [];
  let index = 0;

  while (index < seq.length) {
    const character = seq[index].ch;

    // Line-break sentinel: a soft or hard break renders as <br>, no text. It
    // still counts as whitespace when emphasis flanking looks at its neighbours.
    if (character === '\n') {
      atoms.push({ kind: 'break', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '\\') {
      const next = at(seq, index + 1);
      if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
        atoms.push({ kind: 'text', ch: next, line: seq[index + 1].line });
        index += 2;
        continue;
      }
      atoms.push({ kind: 'text', ch: '\\', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '`') {
      let run = 0;
      while (at(seq, index + run) === '`') run += 1;
      let cursor = index + run;
      let close = -1;
      while (cursor < seq.length) {
        if (seq[cursor].ch === '`') {
          let closing = 0;
          while (at(seq, cursor + closing) === '`') closing += 1;
          if (closing === run) {
            close = cursor;
            break;
          }
          cursor += closing;
        } else {
          cursor += 1;
        }
      }
      if (close === -1) {
        for (let offset = 0; offset < run; offset += 1) {
          atoms.push({ kind: 'text', ch: '`', line: seq[index + offset].line });
        }
        index += run;
        continue;
      }
      const content = seq.slice(index + run, close).map((entry) => ({
        ch: entry.ch === '\n' ? ' ' : entry.ch,
        line: entry.line,
      }));
      let start = 0;
      let end = content.length;
      if (
        end - start >= 2 &&
        content[start].ch === ' ' &&
        content[end - 1].ch === ' ' &&
        content.some((entry) => entry.ch !== ' ')
      ) {
        start += 1;
        end -= 1;
      }
      atoms.push({ kind: 'opaque', chars: content.slice(start, end) });
      index = close + run;
      continue;
    }

    if (character === '!' && at(seq, index + 1) === '[') {
      const image = parseLinkAt(seq, index + 1, true, references);
      if (image) {
        index = image.next;
        continue;
      }
      atoms.push({ kind: 'text', ch: '!', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '[') {
      const link = parseLinkAt(seq, index, false, references);
      if (link) {
        atoms.push({ kind: 'opaque', chars: link.chars });
        index = link.next;
        continue;
      }
      atoms.push({ kind: 'text', ch: '[', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '<') {
      const rest = seqText(seq.slice(index));
      const auto = AUTOLINK_SCHEME.exec(rest) ?? AUTOLINK_EMAIL.exec(rest);
      if (auto) {
        const inner = toSeq(auto[1], seq[index].line);
        atoms.push({ kind: 'opaque', chars: decodeEntitiesInSeq(inner) });
        index += auto[0].length;
        continue;
      }
      if (rest.startsWith('<!--')) {
        const close = rest.indexOf('-->');
        if (close !== -1) {
          index += close + 3;
          continue;
        }
      }
      const tag = HTML_TAG.exec(rest);
      if (tag) {
        index += tag[0].length;
        continue;
      }
      atoms.push({ kind: 'text', ch: '<', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '&') {
      const entity = decodeEntityAt(seq, index);
      if (entity) {
        atoms.push({ kind: 'opaque', chars: entity.chars });
        index = entity.next;
        continue;
      }
      atoms.push({ kind: 'text', ch: '&', line: seq[index].line });
      index += 1;
      continue;
    }

    if (character === '*' || character === '_' || character === '~') {
      let run = 0;
      while (at(seq, index + run) === character) run += 1;
      atoms.push({
        kind: 'delim',
        char: character,
        count: run,
        line: seq[index].line,
        canOpen: false,
        canClose: false,
        consumed: 0,
      });
      index += run;
      continue;
    }

    atoms.push({ kind: 'text', ch: character, line: seq[index].line });
    index += 1;
  }

  pairEmphasis(atoms);

  const out: Seq = [];
  for (const atom of atoms) {
    if (atom.kind === 'text') {
      out.push({ ch: atom.ch, line: atom.line });
    } else if (atom.kind === 'break') {
      continue;
    } else if (atom.kind === 'opaque') {
      out.push(...atom.chars);
    } else {
      for (let left = atom.count - atom.consumed; left > 0; left -= 1) {
        out.push({ ch: atom.char, line: atom.line });
      }
    }
  }
  return out;
}

function neighbourChar(atom: InlineAtom | undefined, side: 'left' | 'right'): string {
  if (!atom) return ' ';
  if (atom.kind === 'text') return atom.ch;
  if (atom.kind === 'break') return ' ';
  if (atom.kind === 'delim') return atom.char;
  if (atom.chars.length === 0) return ' ';
  return side === 'left' ? atom.chars[atom.chars.length - 1].ch : atom.chars[0].ch;
}

function pairEmphasis(atoms: InlineAtom[]): void {
  for (let index = 0; index < atoms.length; index += 1) {
    const atom = atoms[index];
    if (atom.kind !== 'delim') continue;
    const left = neighbourChar(atoms[index - 1], 'left');
    const right = neighbourChar(atoms[index + 1], 'right');
    const leftWhitespace = isWhitespace(left);
    const rightWhitespace = isWhitespace(right);
    const leftPunctuation = isPunctuation(left);
    const rightPunctuation = isPunctuation(right);
    const leftFlanking = !rightWhitespace && (!rightPunctuation || leftWhitespace || leftPunctuation);
    const rightFlanking = !leftWhitespace && (!leftPunctuation || rightWhitespace || rightPunctuation);

    if (atom.char === '_') {
      atom.canOpen = leftFlanking && (!rightFlanking || leftPunctuation);
      atom.canClose = rightFlanking && (!leftFlanking || rightPunctuation);
    } else {
      atom.canOpen = leftFlanking;
      atom.canClose = rightFlanking;
    }
  }

  const openers: number[] = [];

  for (let index = 0; index < atoms.length; index += 1) {
    const closer = atoms[index];
    if (closer.kind !== 'delim') continue;

    if (closer.canClose) {
      while (closer.count - closer.consumed > 0) {
        let found = -1;
        for (let cursor = openers.length - 1; cursor >= 0; cursor -= 1) {
          const opener = atoms[openers[cursor]];
          if (opener.kind !== 'delim' || opener.char !== closer.char) continue;
          if (opener.count - opener.consumed <= 0) {
            openers.splice(cursor, 1);
            continue;
          }
          if (closer.char !== '~') {
            const sum = opener.count + closer.count;
            const bothMultiples = opener.count % 3 === 0 && closer.count % 3 === 0;
            if ((closer.canOpen || opener.canClose) && sum % 3 === 0 && !bothMultiples) {
              continue;
            }
          }
          found = cursor;
          break;
        }
        if (found === -1) break;

        const opener = atoms[openers[found]];
        if (opener.kind !== 'delim') break;
        const openerLeft = opener.count - opener.consumed;
        const closerLeft = closer.count - closer.consumed;
        let use: number;
        if (closer.char === '~') {
          use = Math.min(openerLeft, closerLeft, 2);
        } else {
          use = openerLeft >= 2 && closerLeft >= 2 ? 2 : 1;
        }
        opener.consumed += use;
        closer.consumed += use;
        if (opener.consumed >= opener.count) openers.splice(found, 1);
      }
    }

    if (closer.canOpen && closer.count - closer.consumed > 0) openers.push(index);
  }
}

interface ParsedLink {
  chars: Seq;
  next: number;
}

/** Finds the `]` that closes a bracket opened at `open`. */
function matchingBracket(seq: Seq, open: number): number {
  let depth = 1;
  let index = open + 1;
  while (index < seq.length) {
    const character = seq[index].ch;
    if (character === '\\' && index + 1 < seq.length) {
      index += 2;
      continue;
    }
    if (character === '[') depth += 1;
    else if (character === ']') {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function normalizeReferenceLabel(label: string): string {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

function parseLinkAt(
  seq: Seq,
  open: number,
  image: boolean,
  references: Set<string>
): ParsedLink | null {
  const close = matchingBracket(seq, open);
  if (close === -1) return null;

  const labelSeq = seq.slice(open + 1, close);
  const labelText = seqText(labelSeq);
  let next = close + 1;
  let resolved = false;

  if (at(seq, next) === '(') {
    let cursor = next + 1;
    while (cursor < seq.length && isWhitespace(seq[cursor].ch)) cursor += 1;
    if (at(seq, cursor) === '<') {
      cursor += 1;
      while (cursor < seq.length && seq[cursor].ch !== '>') {
        if (seq[cursor].ch === '\n') return null;
        cursor += 1;
      }
      if (cursor >= seq.length) return null;
      cursor += 1;
    } else {
      let depth = 0;
      while (cursor < seq.length) {
        const character = seq[cursor].ch;
        if (character === '\\' && cursor + 1 < seq.length) {
          cursor += 2;
          continue;
        }
        if (character === '(') depth += 1;
        else if (character === ')') {
          if (depth === 0) break;
          depth -= 1;
        } else if (character === '\n') {
          return null;
        }
        cursor += 1;
      }
      if (cursor >= seq.length) return null;
    }
    while (cursor < seq.length && isWhitespace(seq[cursor].ch)) cursor += 1;
    const titleOpen = at(seq, cursor);
    if (titleOpen === '"' || titleOpen === "'" || titleOpen === '(') {
      const titleClose = titleOpen === '(' ? ')' : titleOpen;
      cursor += 1;
      while (cursor < seq.length && seq[cursor].ch !== titleClose) cursor += 1;
      if (cursor >= seq.length) return null;
      cursor += 1;
      while (cursor < seq.length && isWhitespace(seq[cursor].ch)) cursor += 1;
    }
    if (at(seq, cursor) !== ')') return null;
    resolved = true;
    next = cursor + 1;
  } else if (at(seq, next) === '[') {
    const referenceClose = matchingBracket(seq, next);
    if (referenceClose === -1) return null;
    const referenceText = seqText(seq.slice(next + 1, referenceClose));
    const key = referenceText.trim() === '' ? labelText : referenceText;
    resolved = references.has(normalizeReferenceLabel(key));
    next = referenceClose + 1;
  } else {
    resolved = references.has(normalizeReferenceLabel(labelText));
  }

  if (!resolved) return null;
  if (image) return { chars: [], next };

  // The app's link renderer writes the raw label into the anchor; the browser
  // then decodes entities. Only the escaping backslash before `]` is removed.
  const output: Seq = [];
  let index = 0;
  while (index < labelSeq.length) {
    const character = labelSeq[index];
    if (character.ch === '\\' && at(labelSeq, index + 1) === ']') {
      output.push({ ch: ']', line: character.line });
      index += 2;
      continue;
    }
    // The raw label is written into the anchor's HTML, so tags inside it are
    // parsed away by the browser just like inline HTML in a paragraph.
    if (character.ch === '<') {
      const rest = seqText(labelSeq.slice(index));
      if (rest.startsWith('<!--')) {
        const comment = rest.indexOf('-->');
        if (comment !== -1) {
          index += comment + 3;
          continue;
        }
      }
      const tag = HTML_TAG.exec(rest);
      if (tag) {
        index += tag[0].length;
        continue;
      }
    }
    if (character.ch === '&') {
      const entity = decodeEntityAt(labelSeq, index);
      if (entity) {
        output.push(...entity.chars);
        index = entity.next;
        continue;
      }
    }
    output.push(character);
    index += 1;
  }
  return { chars: output, next };
}

/* -------------------------------------------------------------------------- *
 * Block layer
 * -------------------------------------------------------------------------- */

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const ATX_RE = /^\s{0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const SETEXT_RE = /^\s{0,3}(=+|-+)\s*$/;
const HR_RE = /^\s{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_RE = /^(\s{0,3})([-+*]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const INDENTED_CODE_RE = /^(?:\t| {4})/;
const TABLE_DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const LINK_DEFINITION_RE =
  /^\s{0,3}\[([^\]]+)\]:\s*(?:<[^>]*>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
const LINK_DESTINATION_RE =
  /^\s*(?:<[^>]*>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;

const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'base', 'basefont', 'blockquote', 'body', 'caption',
  'center', 'col', 'colgroup', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hr', 'html', 'iframe', 'legend', 'li',
  'link', 'main', 'menu', 'menuitem', 'nav', 'noframes', 'ol', 'optgroup', 'option',
  'p', 'param', 'pre', 'section', 'source', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th',
  'thead', 'title', 'tr', 'track', 'ul',
]);

const ANNOTATABLE_HTML_TAGS = new Set([
  'p', 'blockquote', 'pre', 'table', 'ul', 'ol',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

/** A line that is exactly one complete HTML tag (CommonMark type 7). */
function isSingleTagLine(text: string): boolean {
  const trimmed = text.trim();
  if (/^<!--[\s\S]*-->$/.test(trimmed)) return true;
  if (/^<\?[\s\S]*\?>$/.test(trimmed)) return true;
  if (/^<![A-Za-z][\s\S]*>$/.test(trimmed)) return true;
  return HTML_TAG.test(trimmed) && trimmed.endsWith('>') && HTML_TAG.exec(trimmed)![0] === trimmed;
}

function collectDefinitions(logical: LogicalLine[]): {
  lines: Set<number>;
  labels: Set<string>;
} {
  const lines = new Set<number>();
  const labels = new Set<string>();
  let fence: { marker: string; length: number } | null = null;
  let previousBlank = true;
  let previousDefinition = false;

  for (let index = 0; index < logical.length; index += 1) {
    const entry = logical[index];
    const text = entry.text;
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(text);
      if (close && close[1][0] === fence.marker && close[1].length >= fence.length) {
        fence = null;
      }
      previousBlank = false;
      previousDefinition = false;
      continue;
    }
    const open = FENCE_RE.exec(text);
    if (open) {
      fence = { marker: open[1][0], length: open[1].length };
      previousBlank = false;
      previousDefinition = false;
      continue;
    }
    if (!text.trim()) {
      previousBlank = true;
      previousDefinition = false;
      continue;
    }
    if (previousBlank || previousDefinition) {
      const definition = LINK_DEFINITION_RE.exec(text);
      if (definition) {
        labels.add(normalizeReferenceLabel(definition[1]));
        lines.add(entry.line);
        previousBlank = false;
        previousDefinition = true;
        continue;
      }
      // A definition's destination may sit on the following line.
      const labelOnly = /^\s{0,3}\[([^\]]+)\]:\s*$/.exec(text);
      const destination = logical[index + 1]?.text;
      if (labelOnly && destination !== undefined && LINK_DESTINATION_RE.test(destination)) {
        labels.add(normalizeReferenceLabel(labelOnly[1]));
        lines.add(entry.line);
        lines.add(logical[index + 1].line);
        index += 1;
        previousBlank = false;
        previousDefinition = true;
        continue;
      }
    }
    previousBlank = false;
    previousDefinition = false;
  }

  return { lines, labels };
}

function headingLevel(type: string): number {
  if (type.length === 2 && type.startsWith('h')) return Number.parseInt(type.slice(1), 10) || 0;
  return 0;
}

function isSetextUnderline(text: string): boolean {
  return SETEXT_RE.test(text);
}

function indentOf(text: string): number {
  let width = 0;
  for (const character of text) {
    if (character === ' ') width += 1;
    else if (character === '\t') width += 4;
    else break;
  }
  return width;
}

function stripIndent(text: string, width: number): string {
  let index = 0;
  while (index < text.length && index < width && text[index] === ' ') index += 1;
  return text.slice(index);
}

function markerKind(marker: string): { ordered: boolean; bullet: string; delimiter: string } {
  const ordered = /^\d/.test(marker);
  return {
    ordered,
    bullet: ordered ? '' : marker,
    delimiter: ordered ? marker[marker.length - 1] : '',
  };
}

function sameListKind(left: { ordered: boolean; bullet: string; delimiter: string }, right: typeof left): boolean {
  return left.ordered === right.ordered && left.bullet === right.bullet && left.delimiter === right.delimiter;
}

function contentIndentOf(match: RegExpExecArray): number {
  const indent = match[1].length;
  const width = match[2].length;
  const spaces = match[3].length;
  if (spaces === 0 || spaces >= 5) return indent + width + 1;
  return indent + width + spaces;
}

function canInterruptParagraph(text: string, next: string | undefined): boolean {
  if (FENCE_RE.test(text)) return true;
  if (ATX_RE.test(text)) return true;
  if (BLOCKQUOTE_RE.test(text)) return true;
  if (HR_RE.test(text)) return true;
  if (htmlBlockTag(text)) return true;
  const list = LIST_RE.exec(text);
  if (list) {
    const marker = list[2];
    if (/\d/.test(marker)) return /^1[.)]$/.test(marker);
  }
  if (next !== undefined && isTableStartText(text, next)) return true;
  return Boolean(list);
}

function startsBlock(lines: LogicalLine[], index: number): boolean {
  const text = lines[index].text;
  return canInterruptParagraph(text, lines[index + 1]?.text);
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let backslashes = 0;
  for (const character of text) {
    if (character === '|') {
      if (backslashes % 2 === 1) current = `${current.slice(0, -1)}|`;
      else {
        cells.push(current);
        current = '';
      }
      backslashes = 0;
      continue;
    }
    current += character;
    backslashes = character === '\\' ? backslashes + 1 : 0;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

function isTableStartText(header: string, delimiter: string): boolean {
  if (!header.includes('|') && !delimiter.includes('|')) return false;
  if (!TABLE_DELIMITER_RE.test(delimiter)) return false;
  return splitTableRow(header).length === splitTableRow(delimiter).length;
}

function isTableStart(lines: LogicalLine[], index: number): boolean {
  const header = lines[index];
  const delimiter = lines[index + 1];
  if (!header || !delimiter) return false;
  return isTableStartText(header.text, delimiter.text);
}

function htmlBlockTag(text: string): string | null {
  const match = /^\s{0,3}<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/.exec(text);
  if (!match) return null;
  const tag = match[1].toLowerCase();
  if (!BLOCK_TAGS.has(tag)) return null;
  return tag;
}

function isHtmlBlockStart(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  if (trimmed.startsWith('<!--') || trimmed.startsWith('<?') || trimmed.startsWith('<!')) return true;
  return htmlBlockTag(text) !== null;
}

/** Flattens raw HTML lines into one character stream (each char keeps its line). */
function htmlChars(lines: LogicalLine[]): Seq {
  const out: Seq = [];
  lines.forEach((entry, index) => {
    if (index > 0) out.push({ ch: '\n', line: entry.line });
    out.push(...toSeq(entry.text, entry.line));
  });
  return out;
}

/** Extracts visible text from raw HTML characters, dropping tags and decoding entities. */
function htmlVisibleText(chars: Seq): Seq {
  const out: Seq = [];
  let inTag = false;
  let index = 0;
  while (index < chars.length) {
    const character = chars[index].ch;
    if (inTag) {
      if (character === '>') inTag = false;
      index += 1;
      continue;
    }
    if (character === '<') {
      inTag = true;
      index += 1;
      continue;
    }
    if (character === '&') {
      const entity = decodeEntityAt(chars, index);
      if (entity) {
        out.push(...entity.chars);
        index = entity.next;
        continue;
      }
    }
    out.push(chars[index]);
    index += 1;
  }
  return out;
}

/**
 * Parses one raw HTML block (bounded by the next blank line) for its
 * annotatable `<p>` and heading elements, the way the browser's tag soup
 * closes an open `<p>` when the next block-level element starts.
 */
function parseAnnotationHtmlBlock(
  logical: LogicalLine[],
  start: number
): { pieces: Piece[]; next: number } {
  let blockEnd = start;
  while (blockEnd < logical.length && logical[blockEnd].text.trim()) blockEnd += 1;
  const raw = htmlChars(logical.slice(start, blockEnd));
  const produced: Piece[] = [];
  let current: { tag: string; chars: Seq; startLine: number; endLine: number } | null = null;

  const closeCurrent = (): void => {
    if (!current) return;
    const type = current.tag;
    produced.push({
      type,
      chars: htmlVisibleText(current.chars),
      leadingWs: false,
      trailingWs: true,
      startLine: current.startLine,
      endLine: Math.max(current.startLine, current.endLine),
    });
    current = null;
  };

  let index = 0;
  while (index < raw.length) {
    const character = raw[index].ch;
    if (character === '<') {
      const rest = seqText(raw.slice(index));
      const close = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>/.exec(rest);
      if (close) {
        if (current && current.tag === close[1].toLowerCase()) closeCurrent();
        index += close[0].length;
        continue;
      }
      const open = HTML_TAG.exec(rest);
      if (open) {
        const name = /^<?\/?([A-Za-z][A-Za-z0-9-]*)/.exec(open[0])?.[1]?.toLowerCase() ?? '';
        const selfClose = /\/>$/.test(open[0]);
        if (name && (name === 'p' || /^h[1-6]$/.test(name)) && !selfClose) {
          closeCurrent();
          current = { tag: name, chars: [], startLine: raw[index].line, endLine: raw[index].line };
        } else if (name && BLOCK_TAGS.has(name) && current?.tag === 'p') {
          closeCurrent();
        }
        index += open[0].length;
        continue;
      }
      if (rest.startsWith('<!--')) {
        const comment = rest.indexOf('-->');
        if (comment !== -1) {
          index += comment + 3;
          continue;
        }
      }
    }
    if (current) {
      current.chars.push(raw[index]);
      current.endLine = raw[index].line;
    }
    index += 1;
  }
  closeCurrent();
  return { pieces: produced, next: blockEnd };
}

/** The textContent of a raw `<pre>`: its `<code>` child, or empty. */
function htmlPreText(chars: Seq): Seq {
  // Concatenate the raw characters, then locate the first <code>…</code>.
  let raw = '';
  const lineAt: number[] = [];
  for (const entry of chars) {
    raw += entry.ch;
    lineAt.push(entry.line);
  }
  const match = /<code[^>]*>([\s\S]*?)<\/code>/i.exec(raw);
  if (!match) return [];
  const inner: Seq = [];
  for (let offset = 0; offset < match[1].length; offset += 1) {
    inner.push({ ch: match[1][offset], line: lineAt[match.index + match[0].indexOf(match[1]) + offset] ?? lineAt[0] ?? 1 });
  }
  return htmlVisibleText(inner);
}

function countTag(text: string, tag: string, selfClose: boolean): { opens: number; closes: number } {
  let opens = 0;
  let closes = 0;
  const openPattern = new RegExp(`<${tag}(?=[\\s/>])`, 'gi');
  const closePattern = new RegExp(`</${tag}\\s*>`, 'gi');
  const selfPattern = new RegExp(`<${tag}(?=[\\s/>])[^>]*/>`, 'gi');
  opens = (text.match(openPattern) ?? []).length;
  if (selfClose) opens -= (text.match(selfPattern) ?? []).length;
  closes = (text.match(closePattern) ?? []).length;
  return { opens, closes };
}

/** Finds the line index (inclusive) holding the closing tag, or -1. */
function findHtmlElementEnd(lines: LogicalLine[], start: number, tag: string): number {
  let depth = 0;
  for (let index = start; index < lines.length; index += 1) {
    const counts = countTag(lines[index].text, tag, true);
    depth += counts.opens - counts.closes;
    if (depth <= 0) return index;
  }
  return -1;
}

interface ParseOptions {
  definitions: Set<number>;
  references: Set<string>;
  /** Paragraph continuation lines lose their leading whitespace in a list item. */
  inListItem: boolean;
}

/**
 * Inside a list item the block tokenizer absorbs an indented continuation line
 * into the paragraph, dropping exactly four columns of indentation. Extra
 * indentation (or fewer than four columns) survives as text.
 */
function itemContinuation(text: string): string {
  if (text.startsWith('\t')) return text.slice(1);
  let spaces = 0;
  while (spaces < text.length && text[spaces] === ' ') spaces += 1;
  return spaces >= 4 ? text.slice(4) : text;
}

function joinInlineLines(lines: LogicalLine[]): Seq {
  const seq: Seq = [];
  lines.forEach((entry, index) => {
    let chars = toSeq(entry.text, entry.line);
    while (chars.length > 0 && isWhitespace(chars[chars.length - 1].ch)) chars.pop();
    let backslashes = 0;
    while (backslashes < chars.length && chars[chars.length - 1 - backslashes].ch === '\\') {
      backslashes += 1;
    }
    if (backslashes % 2 === 1) chars.pop();
    seq.push(...chars);
    if (index < lines.length - 1) seq.push({ ch: '\n', line: entry.line });
  });
  return seq;
}

function makeParagraph(lines: LogicalLine[], references: Set<string>): Piece {
  return {
    type: 'p',
    chars: parseInline(joinInlineLines(lines), references),
    leadingWs: false,
    trailingWs: true,
    startLine: lines[0].line,
    endLine: lines[lines.length - 1].line,
  };
}

function parseBlocks(logical: LogicalLine[], options: ParseOptions): Piece[] {
  const pieces: Piece[] = [];
  let index = 0;

  while (index < logical.length) {
    const entry = logical[index];
    const text = entry.text;

    if (!text.trim()) {
      index += 1;
      continue;
    }

    if (options.definitions.has(entry.line)) {
      index += 1;
      continue;
    }

    const fence = FENCE_RE.exec(text);
    if (fence) {
      const marker = fence[1][0];
      const minimum = fence[1].length;
      const closePattern = new RegExp(`^\\s{0,3}${marker === '`' ? '`' : '~'}{${minimum},}\\s*$`);
      const content: LogicalLine[] = [];
      let cursor = index + 1;
      while (cursor < logical.length && !closePattern.test(logical[cursor].text)) {
        content.push(logical[cursor]);
        cursor += 1;
      }
      const seq: Seq = [];
      content.forEach((line, at) => {
        if (at > 0) seq.push({ ch: ' ', line: line.line });
        seq.push(...toSeq(line.text, line.line));
      });
      const startLine = content.length > 0 ? content[0].line : entry.line;
      const endLine = content.length > 0 ? content[content.length - 1].line : entry.line;
      pieces.push({ type: 'code', chars: seq, leadingWs: false, trailingWs: false, startLine, endLine });
      index = cursor < logical.length ? cursor + 1 : logical.length;
      continue;
    }

    const atx = ATX_RE.exec(text);
    if (atx) {
      const level = atx[1].length;
      let content = atx[2] ?? '';
      content = content.replace(/[ \t]+#+[ \t]*$/, '').replace(/[ \t]+$/, '');
      pieces.push({
        type: `h${level}`,
        chars: parseInline(toSeq(content, entry.line), options.references),
        leadingWs: false,
        trailingWs: true,
        startLine: entry.line,
        endLine: entry.line,
      });
      index += 1;
      continue;
    }

    if (INDENTED_CODE_RE.test(text)) {
      const content: LogicalLine[] = [];
      let cursor = index;
      while (cursor < logical.length) {
        const line = logical[cursor].text;
        if (!line.trim()) {
          let next = cursor + 1;
          while (next < logical.length && !logical[next].text.trim()) next += 1;
          if (next < logical.length && INDENTED_CODE_RE.test(logical[next].text)) {
            content.push({ text: '', line: logical[cursor].line });
            cursor += 1;
            continue;
          }
          break;
        }
        if (!INDENTED_CODE_RE.test(line)) break;
        content.push({ text: line.replace(INDENTED_CODE_RE, ''), line: logical[cursor].line });
        cursor += 1;
      }
      while (content.length > 0 && !content[content.length - 1].text) content.pop();
      const seq: Seq = [];
      content.forEach((line, at) => {
        if (at > 0) seq.push({ ch: ' ', line: line.line });
        seq.push(...toSeq(line.text, line.line));
      });
      const startLine = content.length > 0 ? content[0].line : entry.line;
      const endLine = content.length > 0 ? content[content.length - 1].line : entry.line;
      pieces.push({ type: 'code', chars: seq, leadingWs: false, trailingWs: false, startLine, endLine });
      index = cursor;
      continue;
    }

    if (BLOCKQUOTE_RE.test(text)) {
      const inner: LogicalLine[] = [];
      let cursor = index;
      while (cursor < logical.length) {
        const line = logical[cursor].text;
        if (!line.trim()) break;
        const match = BLOCKQUOTE_RE.exec(line);
        if (match) {
          inner.push({ text: match[1], line: logical[cursor].line });
          cursor += 1;
          continue;
        }
        if (startsBlock(logical, cursor)) break;
        inner.push({ text: line, line: logical[cursor].line });
        cursor += 1;
      }
      const children = parseBlocks(inner, options);
      const chars = joinPieces(children, false);
      pieces.push({
        type: 'blockquote',
        chars,
        leadingWs: true,
        trailingWs: true,
        startLine: entry.line,
        endLine: cursor > index ? logical[cursor - 1].line : entry.line,
      });
      index = cursor;
      continue;
    }

    if (isTableStart(logical, index)) {
      const headerCells = splitTableRow(logical[index].text);
      const columns = splitTableRow(logical[index + 1].text).length;
      const chars: Seq = [];
      const pushRow = (cells: string[], line: number): void => {
        for (let column = 0; column < columns; column += 1) {
          const cell = cells[column] ?? '';
          if (chars.length > 0) chars.push({ ch: ' ', line });
          chars.push(...parseInline(toSeq(cell, line), options.references));
        }
      };
      pushRow(headerCells, entry.line);
      let cursor = index + 2;
      while (cursor < logical.length) {
        const row = logical[cursor];
        if (!row.text.trim() || !row.text.includes('|')) break;
        pushRow(splitTableRow(row.text), row.line);
        cursor += 1;
      }
      pieces.push({
        type: 'table',
        chars,
        leadingWs: true,
        trailingWs: true,
        startLine: entry.line,
        endLine: cursor > index ? logical[cursor - 1].line : entry.line,
      });
      index = cursor;
      continue;
    }

    // A thematic break wins over a list marker (`- - -`, `* * *`).
    if (HR_RE.test(text)) {
      index += 1;
      continue;
    }

    const list = LIST_RE.exec(text);
    if (list) {
      const result = parseList(logical, index, options);
      pieces.push(result.piece);
      index = result.next;
      continue;
    }

    if (isHtmlBlockStart(text)) {
      const trimmed = text.trimStart();
      if (trimmed.startsWith('<!--')) {
        let cursor = index;
        while (cursor < logical.length && !logical[cursor].text.includes('-->')) cursor += 1;
        index = cursor < logical.length ? cursor + 1 : logical.length;
        continue;
      }
      const tag = htmlBlockTag(text);
      if (tag && ANNOTATABLE_HTML_TAGS.has(tag)) {
        if (tag === 'p' || /^h[1-6]$/.test(tag)) {
          // Only unclosed elements need the tag-soup split; a well-formed
          // element is handled below, and bounding it at a blank line would
          // wrongly cut a block that the browser keeps open across blanks.
          let blockEnd = index;
          while (blockEnd < logical.length && logical[blockEnd].text.trim()) blockEnd += 1;
          const closePattern = new RegExp(`</${tag}\\s*>`, 'i');
          let closed = false;
          for (let cursor = index; cursor < blockEnd; cursor += 1) {
            if (closePattern.test(logical[cursor].text)) {
              closed = true;
              break;
            }
          }
          if (!closed) {
            const parsed = parseAnnotationHtmlBlock(logical, index);
            pieces.push(...parsed.pieces);
            index = parsed.next;
            continue;
          }
        }
        const end = findHtmlElementEnd(logical, index, tag);
        const last = end === -1 ? index : end;
        const raw = htmlChars(logical.slice(index, last + 1));
        const visible = tag === 'pre' ? htmlPreText(raw) : htmlVisibleText(raw);
        const type = tag === 'pre' ? 'code' : tag;
        pieces.push({
          type,
          chars: visible,
          leadingWs: false,
          trailingWs: type === 'code' ? false : true,
          startLine: entry.line,
          endLine: logical[last].line,
        });
        index = last + 1;
        continue;
      }
      if (tag) {
        // Void elements never open a container; they render as no block.
        if (VOID_HTML_TAGS.has(tag) || /\/>\s*$/.test(text)) {
          index += 1;
          continue;
        }
        // A raw container: everything nested inside it is not a top-level block.
        const end = findHtmlElementEnd(logical, index, tag);
        if (end === -1) {
          // Unclosed container: skip the rest of the document.
          index = logical.length;
        } else {
          index = end + 1;
        }
        continue;
      }
      // A lone non-block tag or declaration: the render pass emits nothing.
      index += 1;
      continue;
    }

    // CommonMark type 7: a line holding exactly one complete tag starts an
    // HTML block that runs to the next blank line and renders no block. A
    // lone closing tag only closes what is already open, so it is one line.
    if (isSingleTagLine(text)) {
      if (/^<\/[A-Za-z][A-Za-z0-9-]*\s*>$/.test(text.trim())) {
        index += 1;
        continue;
      }
      let cursor = index;
      while (cursor < logical.length && logical[cursor].text.trim()) cursor += 1;
      index = cursor;
      continue;
    }

    const paragraphLines: LogicalLine[] = [entry];
    let cursor = index + 1;
    let setext: number | null = null;
    while (cursor < logical.length) {
      const line = logical[cursor].text;
      if (!line.trim()) break;
      if (isSetextUnderline(line)) {
        setext = line.trim().startsWith('=') ? 1 : 2;
        cursor += 1;
        break;
      }
      if (startsBlock(logical, cursor)) break;
      paragraphLines.push(
        options.inListItem
          ? { text: itemContinuation(logical[cursor].text), line: logical[cursor].line }
          : logical[cursor]
      );
      cursor += 1;
    }

    if (setext !== null) {
      pieces.push({
        type: `h${setext}`,
        chars: parseInline(joinInlineLines(paragraphLines), options.references),
        leadingWs: false,
        trailingWs: true,
        startLine: entry.line,
        endLine: cursor > index ? logical[cursor - 1].line : entry.line,
      });
    } else {
      pieces.push(makeParagraph(paragraphLines, options.references));
    }
    index = cursor;
  }

  return pieces;
}

interface ListResult {
  piece: Piece;
  next: number;
}

function parseList(logical: LogicalLine[], start: number, options: ParseOptions): ListResult {
  const first = LIST_RE.exec(logical[start].text)!;
  const kind = markerKind(first[2]);
  const items: { lines: LogicalLine[]; contentIndent: number }[] = [];
  let loose = false;
  let endLine = logical[start].line;
  let startItem = (match: RegExpExecArray, lineIndex: number): void => {
    endLine = logical[lineIndex].line;
    items.push({
      lines: [{ text: match[4], line: logical[lineIndex].line }],
      contentIndent: contentIndentOf(match),
    });
  };
  startItem(first, start);
  let cursor = start + 1;

  while (cursor < logical.length) {
    const entry = logical[cursor];
    const text = entry.text;

    if (!text.trim()) {
      let next = cursor;
      while (next < logical.length && !logical[next].text.trim()) next += 1;
      if (next >= logical.length) {
        cursor = next;
        break;
      }
      const following = logical[next];
      const nextMatch = LIST_RE.exec(following.text);
      // A line indented at or past the item's content column is item content,
      // even when it is itself a marker of the same kind (a nested list).
      if (indentOf(following.text) >= items[items.length - 1].contentIndent) {
        loose = true;
        const current = items[items.length - 1];
        for (let blank = cursor; blank < next; blank += 1) {
          current.lines.push({ text: '', line: logical[blank].line });
        }
        cursor = next;
        continue;
      }
      if (nextMatch && nextMatch[1].length <= 3 && sameListKind(kind, markerKind(nextMatch[2]))) {
        loose = true;
        cursor = next;
        startItem(nextMatch, next);
        cursor += 1;
        continue;
      }
      cursor = next;
      break;
    }

    const current = items[items.length - 1];
    const match = LIST_RE.exec(text);
    if (indentOf(text) >= current.contentIndent) {
      current.lines.push({ text: stripIndent(text, current.contentIndent), line: entry.line });
      endLine = entry.line;
      cursor += 1;
      continue;
    }
    if (match && match[1].length <= 3 && sameListKind(kind, markerKind(match[2]))) {
      startItem(match, cursor);
      cursor += 1;
      continue;
    }

    if (match) break; // a different list kind starts here
    if (startsBlock(logical, cursor)) break;
    current.lines.push({ text, line: entry.line });
    endLine = entry.line;
    cursor += 1;
  }

  const chars: Seq = [];
  for (let item = 0; item < items.length; item += 1) {
    // A GFM task-list checkbox renders as an <input> with no text content.
    items[item].lines[0].text = items[item].lines[0].text.replace(/^\[[ xX]\][ \t]+/, '');
    const children = parseBlocks(items[item].lines, { ...options, inListItem: true });
    if (!loose) {
      for (const child of children) {
        if (child.type === 'p') child.trailingWs = false;
      }
    }
    if (item > 0) chars.push({ ch: ' ', line: items[item].lines[0].line });
    chars.push(...joinPieces(children, false));
  }

  return {
    piece: {
      type: kind.ordered ? 'ol' : 'ul',
      chars,
      leadingWs: true,
      trailingWs: true,
      startLine: logical[start].line,
      endLine,
    },
    next: cursor,
  };
}

function joinPieces(pieces: Piece[], alwaysBetween: boolean): Seq {
  const chars: Seq = [];
  pieces.forEach((piece, index) => {
    if (index > 0) {
      const previous = pieces[index - 1];
      if (alwaysBetween || previous.trailingWs || piece.leadingWs) {
        chars.push({ ch: ' ', line: piece.startLine });
      }
    }
    chars.push(...piece.chars);
  });
  return chars;
}

/* -------------------------------------------------------------------------- *
 * Document assembly
 * -------------------------------------------------------------------------- */

function normalizePiece(piece: Piece): { text: string; lineOf: number[] } {
  return normalizeSeq(piece.chars);
}

function parseSourceBlocks(lines: string[]): SourceBlock[] {
  const blocks: SourceBlock[] = [];
  let index = 0;

  // Frontmatter renders outside the Markdown block model.
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((line, at) => at > 0 && line.trim() === '---');
    if (close !== -1) {
      blocks.push({
        text: '',
        lineOf: [],
        type: 'frontmatter',
        headingPath: [],
        startLine: 1,
        endLine: close + 1,
      });
      index = close + 1;
    }
  }

  const logical: LogicalLine[] = [];
  for (let cursor = index; cursor < lines.length; cursor += 1) {
    logical.push({ text: lines[cursor], line: cursor + 1 });
  }

  const definitions = collectDefinitions(logical);
  const pieces = parseBlocks(logical, {
    definitions: definitions.lines,
    references: definitions.labels,
    inListItem: false,
  });

  const headingStack: { level: number; text: string }[] = [];
  for (const piece of pieces) {
    const level = headingLevel(piece.type);
    if (level > 0) {
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
    }
    const headingPath = headingStack.map((heading) => heading.text);
    const { text, lineOf } = normalizePiece(piece);
    blocks.push({
      text,
      lineOf,
      type: piece.type,
      headingPath,
      startLine: piece.startLine,
      endLine: piece.endLine,
    });
    if (level > 0) headingStack.push({ level, text });
  }

  return blocks;
}

/** Builds the block-aware projection of the raw Markdown above a line map. */
export function buildSourceProjection(markdown: string): SourceProjection {
  const blocks = parseSourceBlocks(markdown.split(/\r\n?|\n/));
  const characters: string[] = [];
  const lineOf: number[] = [];
  const blockOf: number[] = [];
  const blockOffsets: { start: number; end: number }[] = [];

  blocks.forEach((block, blockIndex) => {
    if (characters.length > 0) {
      characters.push(BOUNDARY);
      lineOf.push(block.startLine);
      blockOf.push(-1);
    }

    const start = characters.length;
    for (let offset = 0; offset < block.text.length; offset += 1) {
      characters.push(block.text[offset]);
      lineOf.push(block.lineOf[offset]);
      blockOf.push(blockIndex);
    }
    blockOffsets.push({ start, end: characters.length });
  });

  return { text: characters.join(''), lineOf, blockOf, blocks, blockOffsets };
}

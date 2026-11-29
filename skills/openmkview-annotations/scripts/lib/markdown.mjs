/* Pure Markdown block model and Anchor construction for the omk CLI.
 *
 * Mirrors the frontend rules in
 * frontend/src/utils/{blockModel,annotationBlocks,selectionAnchor,
 * sourceMarkdownBlocks}.ts — FNV-1a block hashes, whitespace-normalized block
 * text, heading paths, and 48-character quote context — so an Anchor built
 * here resolves as Active in the Preview resolver. No Node APIs, no state:
 * the frontend vitest suite imports these exports directly to keep the two
 * implementations honest.
 */

export const CONTEXT_LENGTH = 48;

/* ------------------------------------------------------------------------- *
 * Pure block model (mirrors frontend/src/utils/blockModel.ts)
 * ------------------------------------------------------------------------- */

export function normalizeBlockText(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

/** FNV-1a over UTF-16 code units; 8 lowercase hex characters. */
export function hashBlockContent(input) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function blockHashFor(type, text, occurrence) {
  return `blk-${hashBlockContent(`${type}\u0001${text}\u0001${occurrence}`)}`;
}

/* ------------------------------------------------------------------------- *
 * Raw-Markdown projection (mirrors frontend/src/utils/sourceMarkdownBlocks.ts)
 *
 * This is the same block model the Source view builds: top-level blocks whose
 * text is the whitespace-normalized `textContent` the Preview would render.
 * Every function below must stay identical in rules to the frontend copy.
 * ------------------------------------------------------------------------- */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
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

function isWhitespace(character) {
  return /\s/u.test(character);
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const UNICODE_PUNCTUATION = /\p{P}/u;

function isPunctuation(character) {
  return ASCII_PUNCTUATION.test(character) || UNICODE_PUNCTUATION.test(character);
}

function toSeq(text, line) {
  const seq = [];
  for (const ch of text) seq.push({ ch, line });
  return seq;
}

/**
 * Collapses a raw character stream to whitespace-normalized text, keeping one
 * source line per output character. A collapsed space reports the line of the
 * last whitespace character in its run.
 */
function normalizeSeq(seq) {
  let text = '';
  const lineOf = [];
  let pendingLine = null;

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

/* Inline layer ------------------------------------------------------------ */

function at(seq, index) {
  return index < seq.length ? seq[index].ch : undefined;
}

function decodeEntityAt(seq, index) {
  const rest = seq
    .slice(index)
    .map((character) => character.ch)
    .join('');
  const match = /^&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/.exec(rest);
  if (!match) return null;
  const body = match[1];
  let decoded = null;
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

function decodeEntitiesInSeq(seq) {
  const out = [];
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
const HTML_TAG =
  /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/;

function seqText(seq) {
  let text = '';
  for (const character of seq) text += character.ch;
  return text;
}

function parseInline(seq, references) {
  const atoms = [];
  let index = 0;

  while (index < seq.length) {
    const character = seq[index].ch;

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

  const out = [];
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

function neighbourChar(atom, side) {
  if (!atom) return ' ';
  if (atom.kind === 'text') return atom.ch;
  if (atom.kind === 'break') return ' ';
  if (atom.kind === 'delim') return atom.char;
  if (atom.chars.length === 0) return ' ';
  return side === 'left' ? atom.chars[atom.chars.length - 1].ch : atom.chars[0].ch;
}

function pairEmphasis(atoms) {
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

  const openers = [];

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
        let use;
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

function matchingBracket(seq, open) {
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

function normalizeReferenceLabel(label) {
  return label.replace(/\s+/g, ' ').trim().toLowerCase();
}

function parseLinkAt(seq, open, image, references) {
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

  const output = [];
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

/* Block layer ------------------------------------------------------------- */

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

function isSingleTagLine(text) {
  const trimmed = text.trim();
  if (/^<!--[\s\S]*-->$/.test(trimmed)) return true;
  if (/^<\?[\s\S]*\?>$/.test(trimmed)) return true;
  if (/^<![A-Za-z][\s\S]*>$/.test(trimmed)) return true;
  return HTML_TAG.test(trimmed) && trimmed.endsWith('>') && HTML_TAG.exec(trimmed)[0] === trimmed;
}

function collectDefinitions(logical) {
  const lines = new Set();
  const labels = new Set();
  let fence = null;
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

function headingLevel(type) {
  if (type.length === 2 && type.startsWith('h')) return Number.parseInt(type.slice(1), 10) || 0;
  return 0;
}

function isSetextUnderline(text) {
  return SETEXT_RE.test(text);
}

function indentOf(text) {
  let width = 0;
  for (const character of text) {
    if (character === ' ') width += 1;
    else if (character === '\t') width += 4;
    else break;
  }
  return width;
}

function stripIndent(text, width) {
  let index = 0;
  while (index < text.length && index < width && text[index] === ' ') index += 1;
  return text.slice(index);
}

function markerKind(marker) {
  const ordered = /^\d/.test(marker);
  return {
    ordered,
    bullet: ordered ? '' : marker,
    delimiter: ordered ? marker[marker.length - 1] : '',
  };
}

function sameListKind(left, right) {
  return left.ordered === right.ordered && left.bullet === right.bullet && left.delimiter === right.delimiter;
}

function contentIndentOf(match) {
  const indent = match[1].length;
  const width = match[2].length;
  const spaces = match[3].length;
  if (spaces === 0 || spaces >= 5) return indent + width + 1;
  return indent + width + spaces;
}

function canInterruptParagraph(text, next) {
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

function startsBlock(lines, index) {
  const text = lines[index].text;
  return canInterruptParagraph(text, lines[index + 1]?.text);
}

function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);

  const cells = [];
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

function isTableStartText(header, delimiter) {
  if (!header.includes('|') && !delimiter.includes('|')) return false;
  if (!TABLE_DELIMITER_RE.test(delimiter)) return false;
  return splitTableRow(header).length === splitTableRow(delimiter).length;
}

function isTableStart(lines, index) {
  const header = lines[index];
  const delimiter = lines[index + 1];
  if (!header || !delimiter) return false;
  return isTableStartText(header.text, delimiter.text);
}

function htmlBlockTag(text) {
  const match = /^\s{0,3}<([A-Za-z][A-Za-z0-9-]*)(?=[\s/>]|$)/.exec(text);
  if (!match) return null;
  const tag = match[1].toLowerCase();
  if (!BLOCK_TAGS.has(tag)) return null;
  return tag;
}

function isHtmlBlockStart(text) {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('<')) return false;
  if (trimmed.startsWith('<!--') || trimmed.startsWith('<?') || trimmed.startsWith('<!')) return true;
  return htmlBlockTag(text) !== null;
}

function htmlChars(lines) {
  const out = [];
  lines.forEach((entry, index) => {
    if (index > 0) out.push({ ch: '\n', line: entry.line });
    out.push(...toSeq(entry.text, entry.line));
  });
  return out;
}

function htmlVisibleText(chars) {
  const out = [];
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

function htmlPreText(chars) {
  let raw = '';
  const lineAt = [];
  for (const entry of chars) {
    raw += entry.ch;
    lineAt.push(entry.line);
  }
  const match = /<code[^>]*>([\s\S]*?)<\/code>/i.exec(raw);
  if (!match) return [];
  const inner = [];
  const offset = match.index + match[0].indexOf(match[1]);
  for (let index = 0; index < match[1].length; index += 1) {
    inner.push({ ch: match[1][index], line: lineAt[offset + index] ?? lineAt[0] ?? 1 });
  }
  return htmlVisibleText(inner);
}

function parseAnnotationHtmlBlock(logical, start) {
  let blockEnd = start;
  while (blockEnd < logical.length && logical[blockEnd].text.trim()) blockEnd += 1;
  const raw = htmlChars(logical.slice(start, blockEnd));
  const produced = [];
  let current = null;

  const closeCurrent = () => {
    if (!current) return;
    produced.push({
      type: current.tag,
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

function countTag(text, tag, selfClose) {
  const openPattern = new RegExp(`<${tag}(?=[\\s/>])`, 'gi');
  const closePattern = new RegExp(`</${tag}\\s*>`, 'gi');
  const selfPattern = new RegExp(`<${tag}(?=[\\s/>])[^>]*/>`, 'gi');
  let opens = (text.match(openPattern) ?? []).length;
  if (selfClose) opens -= (text.match(selfPattern) ?? []).length;
  const closes = (text.match(closePattern) ?? []).length;
  return { opens, closes };
}

function findHtmlElementEnd(lines, start, tag) {
  let depth = 0;
  for (let index = start; index < lines.length; index += 1) {
    const counts = countTag(lines[index].text, tag, true);
    depth += counts.opens - counts.closes;
    if (depth <= 0) return index;
  }
  return -1;
}

function itemContinuation(text) {
  if (text.startsWith('\t')) return text.slice(1);
  let spaces = 0;
  while (spaces < text.length && text[spaces] === ' ') spaces += 1;
  return spaces >= 4 ? text.slice(4) : text;
}

function joinInlineLines(lines) {
  const seq = [];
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

function makeParagraph(lines, references) {
  return {
    type: 'p',
    chars: parseInline(joinInlineLines(lines), references),
    leadingWs: false,
    trailingWs: true,
    startLine: lines[0].line,
    endLine: lines[lines.length - 1].line,
  };
}

function parseBlocks(logical, options) {
  const pieces = [];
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
      const content = [];
      let cursor = index + 1;
      while (cursor < logical.length && !closePattern.test(logical[cursor].text)) {
        content.push(logical[cursor]);
        cursor += 1;
      }
      const seq = [];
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
      const content = [];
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
      const seq = [];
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
      const inner = [];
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
      const chars = [];
      const pushRow = (cells, line) => {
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
        const end = findHtmlElementEnd(logical, index, tag);
        if (end === -1) index = logical.length;
        else index = end + 1;
        continue;
      }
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

    const paragraphLines = [entry];
    let cursor = index + 1;
    let setext = null;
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

function parseList(logical, start, options) {
  const first = LIST_RE.exec(logical[start].text);
  const kind = markerKind(first[2]);
  const items = [];
  let loose = false;
  let endLine = logical[start].line;
  const startItem = (match, lineIndex) => {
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

    if (match) break;
    if (startsBlock(logical, cursor)) break;
    current.lines.push({ text, line: entry.line });
    endLine = entry.line;
    cursor += 1;
  }

  const chars = [];
  for (let item = 0; item < items.length; item += 1) {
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

function joinPieces(pieces, alwaysBetween) {
  const chars = [];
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

function normalizePiece(piece) {
  return normalizeSeq(piece.chars);
}

function parseSourceBlocks(lines) {
  const blocks = [];
  let index = 0;

  // Frontmatter renders outside the annotatable Markdown block model, so the
  // CLI skips it entirely (the web renderer has no anchorable block for it).
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((line, at) => at > 0 && line.trim() === '---');
    if (close !== -1) index = close + 1;
  }

  const logical = [];
  for (let cursor = index; cursor < lines.length; cursor += 1) {
    logical.push({ text: lines[cursor], line: cursor + 1 });
  }

  const definitions = collectDefinitions(logical);
  const pieces = parseBlocks(logical, {
    definitions: definitions.lines,
    references: definitions.labels,
    inListItem: false,
  });

  const headingStack = [];
  for (const piece of pieces) {
    const level = headingLevel(piece.type);
    if (level > 0) {
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
    }
    const headingPath = headingStack.map((heading) => heading.text);
    const { text } = normalizePiece(piece);
    blocks.push({
      text,
      type: piece.type,
      headingPath,
      startLine: piece.startLine,
      endLine: piece.endLine,
    });
    if (level > 0) headingStack.push({ level, text });
  }

  return blocks;
}

/**
 * Raw Markdown -> serializable block model with stable ids, matching the
 * render pass's occurrence-keyed FNV-1a identity.
 */
export function parseMarkdownBlocks(markdown) {
  const blocks = parseSourceBlocks(String(markdown).split(/\r\n?|\n/));
  const occurrences = new Map();

  return blocks.map((block) => {
    const key = `${block.type}\u0001${block.text}`;
    const occurrence = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrence + 1);
    return {
      id: blockHashFor(block.type, block.text, occurrence),
      type: block.type,
      text: block.text,
      headingPath: block.headingPath,
    };
  });
}

function blockSegment(block) {
  return {
    kind: 'block',
    blockHash: block.id,
    blockText: block.text,
    blockType: block.type,
    headingPath: block.headingPath,
  };
}

/**
 * Diagnostic suffix for a failed quote match: up to three blocks sharing the
 * most whitespace-split words with the quote (case-insensitive), or the first
 * two blocks when nothing overlaps. Rendered text, capped at 80 characters,
 * so the agent can retry against the exact block instead of guessing.
 */
function closestBlockExcerpt(blocks, needle) {
  const words = new Set(
    needle.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  );
  const scored = blocks
    .map((block) => ({
      block,
      hits: block.text
        .toLocaleLowerCase()
        .split(/\s+/)
        .reduce((count, word) => (words.has(word) ? count + 1 : count), 0),
    }))
    .filter((entry) => entry.hits > 0)
    .sort((left, right) => right.hits - left.hits)
    .slice(0, 3);

  const pool =
    scored.length > 0
      ? scored
      : blocks.slice(0, 2).map((block) => ({ block }));
  if (pool.length === 0) return '';

  const excerpts = pool.map(({ block }, index) => {
    const text =
      block.text.length > 80 ? `${block.text.slice(0, 77)}...` : block.text;
    return `[${index + 1}] "${text}"`;
  });
  return `; closest blocks: ${excerpts.join(' | ')}`;
}

/**
 * Builds an Anchor from raw Markdown and the text an agent wants to quote.
 *
 * - `quote` omitted -> a whole-file Anchor: one whole-block segment per block.
 * - `quote` equal to a block's full text -> a whole-block Anchor.
 * - otherwise -> a text segment with 48-char prefix/suffix context.
 *
 * The quote is matched against whitespace-normalized block text (what the
 * reader sees), not against raw Markdown syntax.
 */
export function buildAnchorFromMarkdown(markdown, quote) {
  const blocks = parseMarkdownBlocks(markdown);
  if (blocks.length === 0) {
    throw new Error('File has no annotatable content');
  }

  if (quote === undefined || quote === null) {
    return { version: 1, segments: blocks.map(blockSegment) };
  }

  const needle = normalizeBlockText(quote);
  if (!needle) throw new Error('Quote cannot be empty');

  const whole = blocks.find((block) => block.text === needle);
  if (whole) return { version: 1, segments: [blockSegment(whole)] };

  let block = blocks.find((candidate) => candidate.text.includes(needle));
  let start = block ? block.text.indexOf(needle) : -1;

  if (!block) {
    // Case-only drift is tolerated by the resolver; mirror that here.
    const lowerNeedle = needle.toLocaleLowerCase();
    block = blocks.find((candidate) => {
      const lowerText = candidate.text.toLocaleLowerCase();
      return (
        lowerText.length === candidate.text.length &&
        lowerText.includes(lowerNeedle)
      );
    });
    if (block) start = block.text.toLocaleLowerCase().indexOf(lowerNeedle);
  }

  if (!block || start < 0) {
    throw new Error(
      `Quote not found in file: "${needle}"${closestBlockExcerpt(blocks, needle)}`
    );
  }

  const end = start + needle.length;
  return {
    version: 1,
    segments: [
      {
        kind: 'text',
        blockHash: block.id,
        blockText: block.text,
        blockType: block.type,
        headingPath: block.headingPath,
        quote: block.text.slice(start, end),
        prefix: block.text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
        suffix: block.text.slice(end, Math.min(block.text.length, end + CONTEXT_LENGTH)),
      },
    ],
  };
}

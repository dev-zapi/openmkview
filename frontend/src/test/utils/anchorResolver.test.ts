import { describe, expect, it } from 'vitest';
import { resolveAnchor } from '../../utils/anchorResolver';
import type { BlockModel } from '../../utils/blockModel';
import type { AnnotationAnchor, BlockAnchorSegment, TextAnchorSegment } from '../../types';

function block(
  id: string,
  text: string,
  options: Partial<BlockModel> = {}
): BlockModel {
  return {
    id,
    type: options.type ?? 'p',
    text,
    headingPath: options.headingPath ?? [],
  };
}

/** A stored segment whose hash no longer identifies the current block. */
function textSegment(
  stored: BlockModel,
  quote: string,
  options: { prefix?: string; suffix?: string } = {}
): TextAnchorSegment {
  return {
    kind: 'text',
    blockHash: stored.id,
    blockText: stored.text,
    blockType: stored.type,
    headingPath: stored.headingPath,
    quote,
    prefix: options.prefix ?? '',
    suffix: options.suffix ?? '',
  };
}

function blockSegment(
  stored: BlockModel,
  blockText = stored.text
): BlockAnchorSegment {
  return {
    kind: 'block',
    blockHash: stored.id,
    blockText,
    blockType: stored.type,
    headingPath: stored.headingPath,
  };
}

function textAnchor(...segments: AnnotationAnchor['segments']): AnnotationAnchor {
  return { version: 1, segments };
}

describe('anchorResolver utils', () => {
  it('resolves an exact quote to its character range in a block', () => {
    const target = block('blk-a', 'The quick brown fox jumps over the lazy dog.');
    const resolution = resolveAnchor([target], textAnchor(textSegment(target, 'brown fox')));

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-a',
          start: 10,
          end: 19,
          quote: 'brown fox',
        },
      ],
    });
  });

  it('resolves normalized whitespace edits from a stale hash', () => {
    const stored = block('blk-stale', 'alpha   beta\n\tgamma');
    const current = block('blk-current', 'alpha beta gamma');
    const resolution = resolveAnchor(
      [current],
      textAnchor(textSegment(stored, 'beta   gamma'))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current',
          start: 6,
          end: 16,
          quote: 'beta gamma',
        },
      ],
    });
  });

  it('resolves after blocks are reordered and a new block is inserted above', () => {
    const stored = block('blk-stale', 'Keep this sentence intact.');
    const inserted = block('blk-new', 'A newly inserted paragraph.');
    const target = block('blk-current', 'Keep this sentence intact.');
    const resolution = resolveAnchor(
      [inserted, target],
      textAnchor(textSegment(stored, 'this sentence'))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current',
          start: 5,
          end: 18,
          quote: 'this sentence',
        },
      ],
    });
  });

  it('resolves when the quote survives a light rewrite nearby', () => {
    const stored = block('blk-stale', 'An old observation in a paragraph.');
    const rewritten = block('blk-current', 'An old observation in a fine paragraph.');
    const resolution = resolveAnchor(
      [rewritten],
      textAnchor(textSegment(stored, 'old observation', { suffix: ' in a fine paragraph.' }))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current',
          start: 3,
          end: 18,
          quote: 'old observation',
        },
      ],
    });
  });

  it('reports Outdated when the surrounding block is heavily rewritten', () => {
    // Most of the stored block is gone; the surviving quote does not witness
    // that this is still the block the annotation was taken from (#50).
    const stored = block('blk-stale', 'An old observation in a paragraph.');
    const rewritten = block(
      'blk-current',
      'A rewritten paragraph keeps this observation intact.'
    );
    const resolution = resolveAnchor(
      [rewritten],
      textAnchor(textSegment(stored, 'this observation', { suffix: ' intact' }))
    );

    expect(resolution).toEqual({
      status: 'outdated',
      snapshot: 'this observation',
    });
  });

  it('reports Outdated with a snapshot when the quote is gone', () => {
    const stored = block('blk-stale', 'Original text to annotate.');
    const rewritten = block('blk-current', 'Completely different prose now.');
    const resolution = resolveAnchor(
      [rewritten],
      textAnchor(textSegment(stored, 'text to annotate'))
    );

    expect(resolution).toEqual({
      status: 'outdated',
      snapshot: 'text to annotate',
    });
  });

  it('resolves a cross-block anchor into one segment per block', () => {
    const storedFirst = block('blk-stale-a', 'The argument starts in the first paragraph.');
    const storedSecond = block('blk-stale-b', 'It continues into the second paragraph.');
    const storedThird = block('blk-stale-c', 'And ends in the third paragraph.');
    const currentFirst = block('blk-current-a', 'The argument starts in the first paragraph.');
    const currentSecond = block('blk-current-b', 'It continues into the second paragraph.');
    const currentThird = block('blk-current-c', 'And ends in the third paragraph.');

    const resolution = resolveAnchor(
      [currentFirst, currentSecond, currentThird],
      textAnchor(
        textSegment(storedFirst, 'starts in the first paragraph'),
        textSegment(storedSecond, 'It continues into the second paragraph'),
        textSegment(storedThird, 'And ends in the third')
      )
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current-a',
          start: 13,
          end: 42,
          quote: 'starts in the first paragraph',
        },
        {
          kind: 'text',
          blockId: 'blk-current-b',
          start: 0,
          end: 38,
          quote: 'It continues into the second paragraph',
        },
        {
          kind: 'text',
          blockId: 'blk-current-c',
          start: 0,
          end: 21,
          quote: 'And ends in the third',
        },
      ],
    });
  });

  it('reports the whole anchor Outdated when one segment no longer matches', () => {
    const storedFirst = block('blk-stale-a', 'The kept first part.');
    const storedSecond = block('blk-stale-b', 'The removed second part.');
    const currentFirst = block('blk-current-a', 'The kept first part.');
    const currentSecond = block('blk-current-b', 'Entirely new wording here.');

    const resolution = resolveAnchor(
      [currentFirst, currentSecond],
      textAnchor(
        textSegment(storedFirst, 'kept first part'),
        textSegment(storedSecond, 'removed second part')
      )
    );

    expect(resolution).toEqual({
      status: 'outdated',
      snapshot: 'kept first part\n\nremoved second part',
    });
  });

  it('prefers matching context over a stale block hash', () => {
    // The stored hash still points at the first block, but the annotation was
    // taken from the second one; context must win.
    const stored = block('blk-stale', 'Mention of the repeated phrase.');
    const first = block('blk-first', 'First mention of the repeated phrase here.');
    const second = block('blk-second', 'A later mention of the repeated phrase too.');
    const resolution = resolveAnchor(
      [first, second],
      textAnchor(
        textSegment(stored, 'the repeated phrase', {
          prefix: 'A later mention of ',
          suffix: ' too.',
        })
      )
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-second',
          start: 19,
          end: 38,
          quote: 'the repeated phrase',
        },
      ],
    });
  });

  it('reports Outdated for equal-score duplicate quotes with no context', () => {
    const stored = block('blk-stale', 'mention of the repeated phrase');
    const first = block('blk-first', 'First mention of the repeated phrase here.');
    const second = block('blk-second', 'A later mention of the repeated phrase too.');

    const resolution = resolveAnchor(
      [first, second],
      textAnchor(textSegment(stored, 'the repeated phrase'))
    );

    expect(resolution).toEqual({
      status: 'outdated',
      snapshot: 'the repeated phrase',
    });
  });

  it('uses document order for equal occurrences inside one block', () => {
    const target = block('blk-current', 'alpha beta alpha beta');
    const stored = block('blk-stale', 'alpha beta alpha beta');

    const resolution = resolveAnchor(
      [target],
      textAnchor(textSegment(stored, 'beta'))
    );

    expect(resolution.status).toBe('resolved');
    if (resolution.status !== 'resolved') return;
    expect(resolution.segments[0]).toMatchObject({ start: 6, end: 10 });
  });

  it('resolves a whole-block anchor after a heading-path change from a stale hash', () => {
    const stored = block('blk-stale', 'Stable paragraph content.', {
      headingPath: ['Old heading'],
    });
    const renamed = block('blk-current', 'Stable paragraph content.', {
      headingPath: ['New heading'],
    });
    const resolution = resolveAnchor(
      [renamed],
      textAnchor(blockSegment(stored))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [{ kind: 'block', blockId: 'blk-current' }],
    });
  });

  it('reports an ambiguous whole-block anchor Outdated instead of guessing', () => {
    const stored = block('blk-stale', 'Identical paragraph.');
    const first = block('blk-first', 'Identical paragraph.');
    const second = block('blk-second', 'Identical paragraph.');

    const resolution = resolveAnchor(
      [first, second],
      textAnchor(blockSegment(stored))
    );

    expect(resolution.status).toBe('outdated');
  });

  it('does not let a stale hash pick the inserted duplicate above', () => {
    const stored = block('blk-now-inserted', 'Identical paragraph.', {
      headingPath: ['Original Section'],
    });
    const inserted = block('blk-now-inserted', 'Identical paragraph.', {
      headingPath: ['Other Section'],
    });
    const original = block('blk-current', 'Identical paragraph.', {
      headingPath: ['Original Section'],
    });

    const resolution = resolveAnchor(
      [inserted, original],
      textAnchor(textSegment(stored, 'Identical paragraph'))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current',
          start: 0,
          end: 19,
          quote: 'Identical paragraph',
        },
      ],
    });
  });

  it('resolves by text when inline formatting changed', () => {
    const stored = block('blk-stale', 'Call the **function** now.');
    const formatted = block('blk-current', 'Call the function now.');
    const resolution = resolveAnchor(
      [formatted],
      textAnchor(textSegment(stored, 'the function'))
    );

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-current',
          start: 5,
          end: 17,
          quote: 'the function',
        },
      ],
    });
  });

  it('marks empty anchors and empty block models Outdated', () => {
    const target = block('blk-a', 'alpha');

    expect(resolveAnchor([], textAnchor(textSegment(target, 'alpha')))).toMatchObject({
      status: 'outdated',
    });
    expect(resolveAnchor([target], { version: 1, segments: [] })).toMatchObject({
      status: 'outdated',
    });
  });

  it('keeps resolving whole-block anchors from the previous version', () => {
    const target = block('blk-current', 'whole paragraph', { headingPath: ['Intro'] });
    const stored = block('blk-stale', 'whole paragraph', { headingPath: ['Intro'] });
    const resolution = resolveAnchor([target], textAnchor(blockSegment(stored)));

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [{ kind: 'block', blockId: 'blk-current' }],
    });
  });

  it('prefers the exact-case occurrence when case-insensitive scores tie', () => {
    const target = block('blk-a', 'HELLO hello');
    const resolution = resolveAnchor([target], textAnchor(textSegment(target, 'hello')));

    expect(resolution).toEqual({
      status: 'resolved',
      segments: [
        {
          kind: 'text',
          blockId: 'blk-a',
          start: 6,
          end: 11,
          quote: 'hello',
        },
      ],
    });
  });

  describe('block witness (#50)', () => {
    it('reports Outdated when the block is deleted and an unrelated block holds the quote', () => {
      // The stored block is gone. The surviving occurrence scores best only
      // because it is the sole one, with a single space of context agreeing.
      const stored = block('blk-stale', 'The deployment guide explains every step.');
      const unrelated = block(
        'blk-other',
        'A completely unrelated paragraph that happens to mention every step.'
      );
      const resolution = resolveAnchor(
        [unrelated],
        textAnchor(
          textSegment(stored, 'every step', { prefix: ' ' })
        )
      );

      expect(resolution).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('resolves in place after a benign edit elsewhere in the block', () => {
      const stored = block('blk-stale', 'The quick brown fox jumps over the lazy dog.');
      const edited = block('blk-current', 'The quick brown fox jumps over the sleepy dog.');
      const resolution = resolveAnchor(
        [edited],
        textAnchor(
          textSegment(stored, 'quick brown fox', {
            prefix: 'The ',
            suffix: ' jumps over the lazy dog.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'resolved',
        segments: [
          {
            kind: 'text',
            blockId: 'blk-current',
            start: 4,
            end: 19,
            quote: 'quick brown fox',
          },
        ],
      });
    });

    it('resolves when the block is split around the quote', () => {
      const stored = block(
        'blk-stale',
        'The first section explains the setup and the second section explains the options.'
      );
      const first = block('blk-first', 'The first section explains the setup');
      const second = block(
        'blk-second',
        'and the second section explains the options.'
      );
      const resolution = resolveAnchor(
        [first, second],
        textAnchor(
          textSegment(stored, 'the setup', { prefix: 'The first section explains ' })
        )
      );

      expect(resolution).toEqual({
        status: 'resolved',
        segments: [
          {
            kind: 'text',
            blockId: 'blk-first',
            start: 27,
            end: 36,
            quote: 'the setup',
          },
        ],
      });
    });

    it('resolves when the block is merged with another paragraph', () => {
      const stored = block(
        'blk-stale',
        'The introductory paragraph clearly sets context.'
      );
      const merged = block(
        'blk-merged',
        'The introductory paragraph clearly sets context. The details paragraph continues with more text here.'
      );
      const resolution = resolveAnchor(
        [merged],
        textAnchor(
          textSegment(stored, 'sets context', {
            prefix: 'The introductory paragraph clearly ',
            suffix: '.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'resolved',
        segments: [
          {
            kind: 'text',
            blockId: 'blk-merged',
            start: 35,
            end: 47,
            quote: 'sets context',
          },
        ],
      });
    });

    it('resolves when a sentence is appended to a short block', () => {
      const stored = block('blk-stale', 'Alpha beta gamma delta epsilon.');
      const appended = block(
        'blk-grown',
        'Alpha beta gamma delta epsilon. Zeta eta theta iota kappa.'
      );
      const resolution = resolveAnchor(
        [appended],
        textAnchor(
          textSegment(stored, 'beta', {
            prefix: 'Alpha ',
            suffix: ' gamma delta epsilon.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'resolved',
        segments: [
          {
            kind: 'text',
            blockId: 'blk-grown',
            start: 6,
            end: 10,
            quote: 'beta',
          },
        ],
      });
    });

    it('reports Outdated when two near-copies exist and neither is exact', () => {
      const stored = block('blk-stale', 'The server listens on port four five six seven.', {
        headingPath: ['Server'],
      });
      const nearFirst = block('blk-first', 'The server listens on port four five six eight.', {
        headingPath: ['Server'],
      });
      const nearSecond = block('blk-second', 'The server listens on port four five six nine.', {
        headingPath: ['Other'],
      });
      const resolution = resolveAnchor(
        [nearFirst, nearSecond],
        textAnchor(
          textSegment(stored, 'listens on port', {
            prefix: 'The server ',
            suffix: ' four five six seven.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'outdated',
        snapshot: 'listens on port',
      });
    });

    it('resolves an exact block even when a near-copy exists elsewhere', () => {
      const stored = block('blk-stale', 'The server listens on port four five six seven.');
      const exact = block('blk-exact', 'The server listens on port four five six seven.');
      const near = block('blk-near', 'The server listens on port four five six eight.');
      const resolution = resolveAnchor(
        [exact, near],
        textAnchor(
          textSegment(stored, 'listens on port', {
            prefix: 'The server ',
            suffix: ' four five six seven.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'resolved',
        segments: [
          {
            kind: 'text',
            blockId: 'blk-exact',
            start: 11,
            end: 26,
            quote: 'listens on port',
          },
        ],
      });
    });

    it('does not jump to a repeated passage when the quote left its edited block', () => {
      const stored = block(
        'blk-stale',
        'The deployment guide explains every step in detail.'
      );
      const edited = block(
        'blk-edited',
        'The deployment guide describes the workflow in detail.'
      );
      const repeated = block(
        'blk-repeated',
        'Our final summary repeats every step of the process.'
      );
      const resolution = resolveAnchor(
        [edited, repeated],
        textAnchor(
          textSegment(stored, 'every step', {
            prefix: 'The deployment guide explains ',
            suffix: ' in detail.',
          })
        )
      );

      expect(resolution).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('does not jump to a repeated passage when the quote survives next to an edit', () => {
      // The edit breaks the prefix right next to the quote, while the other
      // block keeps more of the stored context, so scoring picks the repeated
      // block (scores: edited 187, repeated 475). Its tokens are not a superset
      // of the stored block's, so the block witness is what rejects it:
      // overlap 0.538 < 0.6 and the block neither contains nor is contained.
      const stored = block('blk-stale', 'The deployment guide explains every step in detail.');
      const edited = block(
        'blk-edited',
        'The deployment guide describes every step in detail.'
      );
      const repeated = block(
        'blk-repeated',
        'Intro. Our summary repeats: deployment guide explains every step in detail with examples.'
      );
      const resolution = resolveAnchor(
        [edited, repeated],
        textAnchor(
          textSegment(stored, 'every step', {
            prefix: 'The deployment guide explains ',
            suffix: ' in detail.',
          })
        )
      );

      expect(resolution).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('reports Outdated when the annotated sentence moved to another paragraph', () => {
      const stored = block(
        'blk-stale',
        'We must document the release process before shipping it to customers.'
      );
      const original = block(
        'blk-original',
        'We must review everything before shipping it to customers.'
      );
      const moved = block(
        'blk-moved',
        'Additional notes: document the release process carefully.'
      );
      const resolution = resolveAnchor(
        [original, moved],
        textAnchor(
          textSegment(stored, 'document the release process', {
            prefix: 'We must ',
            suffix: ' before shipping it to customers.',
          })
        )
      );

      expect(resolution).toEqual({
        status: 'outdated',
        snapshot: 'document the release process',
      });
    });
  });
});

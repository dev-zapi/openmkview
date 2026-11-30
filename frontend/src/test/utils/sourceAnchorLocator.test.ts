import { describe, expect, it } from 'vitest';
import { locateAnchorInSource } from '../../utils/sourceAnchorLocator';
import type {
  AnnotationAnchor,
  BlockAnchorSegment,
  TextAnchorSegment,
} from '../../types';

function textSegment(
  quote: string,
  options: { prefix?: string; suffix?: string; headingPath?: string[]; blockText?: string } = {}
): TextAnchorSegment {
  return {
    kind: 'text',
    blockHash: 'blk-stale',
    blockText: options.blockText ?? quote,
    blockType: 'p',
    headingPath: options.headingPath ?? [],
    quote,
    prefix: options.prefix ?? '',
    suffix: options.suffix ?? '',
  };
}

function blockSegment(
  blockText: string,
  options: { headingPath?: string[] } = {}
): BlockAnchorSegment {
  return {
    kind: 'block',
    blockHash: 'blk-stale',
    blockText,
    blockType: 'p',
    headingPath: options.headingPath ?? [],
  };
}

function anchor(...segments: AnnotationAnchor['segments']): AnnotationAnchor {
  return { version: 1, segments };
}

describe('sourceAnchorLocator utils', () => {
  it('locates an exact quote on its source line', () => {
    const markdown = [
      '# Source Echo',
      '',
      'The quick brown fox jumps over the lazy dog.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('quick brown fox', {
          blockText: 'The quick brown fox jumps over the lazy dog.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('locates a whitespace-drifted quote spanning source lines', () => {
    // The renderer is given `breaks: true`, so a soft break adds no space. The
    // space between "quick" and "brown" comes from the leading whitespace of
    // the continuation line, which the renderer collapses to one space.
    const markdown = [
      '# Source Echo',
      '',
      'The   quick',
      '  brown fox jumps over the lazy dog.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('quick    brown   fox', {
          blockText: 'The quick brown fox jumps over the lazy dog.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 4 }],
    });
  });

  it('locates a case-drifted quote', () => {
    const markdown = ['# Source Echo', '', 'The Quick Brown Fox jumps.', ''].join('\n');

    const location = locateAnchorInSource(markdown, anchor(textSegment('quick brown fox')));

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('returns every source range for a multi-segment Anchor', () => {
    const markdown = [
      '# Source Echo',
      '',
      'The quick brown fox jumps.',
      '',
      'A second paragraph explains the next step.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('quick brown fox', {
          blockText: 'The quick brown fox jumps.',
        }),
        textSegment('second paragraph explains', {
          blockText: 'A second paragraph explains the next step.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [
        { start: 3, end: 3 },
        { start: 5, end: 5 },
      ],
    });
  });

  it('locates quotes spanning fenced code lines', () => {
    const markdown = [
      '# Code',
      '',
      '```js',
      'const value = 1;',
      'const other = 2;',
      '```',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(textSegment('value = 1; const other = 2;'))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 4, end: 5 }],
    });
  });

  it('locates a whole-block Anchor whose rendered text drops inline markup', () => {
    const markdown = [
      '# Source Echo',
      '',
      'The **quick** brown fox _jumps_ over the lazy dog.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(blockSegment('The quick brown fox jumps over the lazy dog.'))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('becomes Outdated when any segment cannot be located', () => {
    const markdown = ['# Source Echo', '', 'The quick brown fox jumps.', ''].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(textSegment('quick brown fox'), textSegment('a quote that is gone'))
    );

    expect(location).toEqual({
      status: 'outdated',
      snapshot: 'quick brown fox\n\na quote that is gone',
    });
  });

  it('uses stored context to choose between repeated quotes', () => {
    const markdown = [
      '# Source Echo',
      '',
      'Alpha context repeated target sentence.',
      '',
      'Beta context repeated target sentence.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('repeated target sentence', {
          prefix: 'Beta context ',
          suffix: '.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 5, end: 5 }],
    });
  });

  it('uses the heading path to choose between identical paragraphs', () => {
    const markdown = [
      '# First Section',
      '',
      'Identical words in both sections.',
      '',
      '# Second Section',
      '',
      'Identical words in both sections.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('Identical words', {
          headingPath: ['Second Section'],
          blockText: 'Identical words in both sections.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 7, end: 7 }],
    });
  });

  it('never guesses when a quote is equally plausible on different lines', () => {
    const markdown = [
      '# Source Echo',
      '',
      'A shared sentence appears here.',
      '',
      'A shared sentence appears here.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(textSegment('A shared sentence appears here.'))
    );

    expect(location).toEqual({
      status: 'outdated',
      snapshot: 'A shared sentence appears here.',
    });
  });

  it('accepts repeated occurrences that map to the same source line', () => {
    const markdown = ['# Echo', '', 'echo echo echo', ''].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(textSegment('echo', { blockText: 'echo echo echo' }))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('locates a heading block by its rendered text', () => {
    const markdown = ['# Echo Title', '', 'Body.', ''].join('\n');

    const location = locateAnchorInSource(markdown, anchor(blockSegment('Echo Title')));

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 1, end: 1 }],
    });
  });

  it('locates a fenced code block by its source text, not the fence lines', () => {
    const markdown = [
      '# Code',
      '',
      '```rust',
      'const value = 1;',
      'const other = 2;',
      '```',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(blockSegment('const value = 1; const other = 2;'))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 4, end: 5 }],
    });
  });

  it('locates rendered inline-code text', () => {
    const markdown = ['# Commands', '', 'Run `npm test` before committing.', ''].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(blockSegment('Run npm test before committing.'))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('merges segments that land on the same source line', () => {
    const markdown = ['# Source Echo', '', 'The quick brown fox jumps.', ''].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('quick', { blockText: 'The quick brown fox jumps.' }),
        textSegment('brown fox', { blockText: 'The quick brown fox jumps.' })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('is Outdated for missing, empty, or malformed Anchors', () => {
    const markdown = ['# Source Echo', '', 'The quick brown fox jumps.', ''].join('\n');

    expect(locateAnchorInSource(markdown, null)).toEqual({
      status: 'outdated',
      snapshot: '',
    });
    expect(locateAnchorInSource(markdown, { version: 1, segments: [] })).toEqual({
      status: 'outdated',
      snapshot: '',
    });
    expect(
      locateAnchorInSource(markdown, {
        version: 1,
        segments: [{ kind: 'text' } as unknown as TextAnchorSegment],
      })
    ).toEqual({ status: 'outdated', snapshot: '' });
  });

  // Reviewer repro: exact-case matching must not discard a better
  // case-drifted occurrence on another line.
  it('scores exact and case-insensitive occurrences together', () => {
    const markdown = [
      '# Source Echo',
      '',
      'Alpha context repeated target sentence.',
      '',
      'Beta context Repeated target sentence.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('repeated target sentence', {
          prefix: 'Beta context ',
          suffix: '.',
          blockText: 'Beta context Repeated target sentence.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 5, end: 5 }],
    });
  });

  it('still prefers an exact occurrence when its context is better', () => {
    const markdown = [
      '# Source Echo',
      '',
      'Beta context repeated target sentence.',
      '',
      'Alpha context Repeated target sentence.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('repeated target sentence', {
          prefix: 'Beta context ',
          suffix: '.',
          blockText: 'Beta context repeated target sentence.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('never matches text across a block boundary', () => {
    const markdown = [
      '# Paragraphs',
      '',
      'Alpha ends here.',
      '',
      'Beta starts now.',
      '',
    ].join('\n');

    expect(
      locateAnchorInSource(markdown, anchor(textSegment('here. Beta starts')))
    ).toEqual({ status: 'outdated', snapshot: 'here. Beta starts' });

    expect(
      locateAnchorInSource(
        markdown,
        anchor(textSegment('Alpha ends here. Beta starts now.'))
      )
    ).toEqual({
      status: 'outdated',
      snapshot: 'Alpha ends here. Beta starts now.',
    });
  });

  it('requires a whole-block match to equal the full block', () => {
    const markdown = [
      '# Paragraphs',
      '',
      'Alpha ends here.',
      '',
      'Beta starts now.',
      '',
    ].join('\n');

    expect(
      locateAnchorInSource(markdown, anchor(blockSegment('Beta starts')))
    ).toEqual({ status: 'outdated', snapshot: 'Beta starts' });

    expect(
      locateAnchorInSource(markdown, anchor(blockSegment('Beta starts now.')))
    ).toEqual({
      status: 'located',
      ranges: [{ start: 5, end: 5 }],
    });
  });

  it('keeps a literal asterisk in text', () => {
    const markdown = ['# Math', '', 'The 2 * 3 table.', ''].join('\n');

    expect(
      locateAnchorInSource(markdown, anchor(blockSegment('The 2 * 3 table.')))
    ).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('treats four-space-indented code verbatim', () => {
    const markdown = [
      '# Indented Code',
      '',
      '    const value = **1**;',
      '',
    ].join('\n');

    expect(
      locateAnchorInSource(
        markdown,
        anchor(blockSegment('const value = **1**;'))
      )
    ).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  it('decodes named and numeric HTML entities', () => {
    const named = ['# Entities', '', 'AT&amp;T &amp; 5 &lt; 6 &mdash; done.', ''].join('\n');
    expect(
      locateAnchorInSource(named, anchor(blockSegment('AT&T & 5 < 6 — done.')))
    ).toEqual({ status: 'located', ranges: [{ start: 3, end: 3 }] });

    const numeric = ['# Entities', '', 'Copyright &#169; 2026', ''].join('\n');
    expect(
      locateAnchorInSource(numeric, anchor(blockSegment('Copyright © 2026')))
    ).toEqual({ status: 'located', ranges: [{ start: 3, end: 3 }] });
  });

  it('resolves setext headings and their heading paths', () => {
    const markdown = [
      'Alpha Title',
      '===========',
      '',
      'Identical words in both sections.',
      '',
      'Beta Title',
      '==========',
      '',
      'Identical words in both sections.',
      '',
    ].join('\n');

    expect(
      locateAnchorInSource(markdown, anchor(blockSegment('Alpha Title')))
    ).toEqual({ status: 'located', ranges: [{ start: 1, end: 2 }] });

    expect(
      locateAnchorInSource(
        markdown,
        anchor(
          textSegment('Identical words', {
            headingPath: ['Beta Title'],
            blockText: 'Identical words in both sections.',
          })
        )
      )
    ).toEqual({ status: 'located', ranges: [{ start: 9, end: 9 }] });
  });

  it('uses block text to disambiguate text segments like the Preview resolver', () => {
    const markdown = [
      '# Document',
      '',
      'Target phrase in first block.',
      '',
      'Target phrase in second block with extra words.',
      '',
    ].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(
        textSegment('Target phrase', {
          blockText: 'Target phrase in second block with extra words.',
        })
      )
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 5, end: 5 }],
    });
  });

  it('returns numeric lines for a quote ending with an astral character', () => {
    const markdown = ['# Emoji', '', 'A block ends with 📂', ''].join('\n');

    const location = locateAnchorInSource(
      markdown,
      anchor(textSegment('ends with 📂', { blockText: 'A block ends with 📂' }))
    );

    expect(location).toEqual({
      status: 'located',
      ranges: [{ start: 3, end: 3 }],
    });
  });

  describe('block witness (#50)', () => {
    it('reports Outdated when the block is deleted and an unrelated block holds the quote', () => {
      const markdown = [
        '# Intro',
        '',
        'A completely unrelated paragraph that happens to mention every step.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('every step', {
            prefix: ' ',
            blockText: 'The deployment guide explains every step.',
          })
        )
      );

      expect(location).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('resolves in place after a benign edit elsewhere in the block', () => {
      const markdown = [
        '# Edit',
        '',
        'The quick brown fox jumps over the sleepy dog.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('quick brown fox', {
            prefix: 'The ',
            suffix: ' jumps over the lazy dog.',
            blockText: 'The quick brown fox jumps over the lazy dog.',
          })
        )
      );

      expect(location).toEqual({ status: 'located', ranges: [{ start: 3, end: 3 }] });
    });

    it('resolves when the block is split around the quote', () => {
      const markdown = [
        '# Split',
        '',
        'The first section explains the setup',
        '',
        'and the second section explains the options.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('the setup', {
            prefix: 'The first section explains ',
            blockText:
              'The first section explains the setup and the second section explains the options.',
          })
        )
      );

      expect(location).toEqual({ status: 'located', ranges: [{ start: 3, end: 3 }] });
    });

    it('reports Outdated when two near-copies exist and neither is exact', () => {
      const markdown = [
        '# A',
        '',
        'The server listens on port four five six eight.',
        '',
        '# B',
        '',
        'The server listens on port four five six nine.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('listens on port', {
            headingPath: ['A'],
            prefix: 'The server ',
            suffix: ' four five six seven.',
            blockText: 'The server listens on port four five six seven.',
          })
        )
      );

      expect(location).toEqual({ status: 'outdated', snapshot: 'listens on port' });
    });

    it('resolves an exact block even when a near-copy exists elsewhere', () => {
      const markdown = [
        '# A',
        '',
        'The server listens on port four five six seven.',
        '',
        '# B',
        '',
        'The server listens on port four five six eight.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('listens on port', {
            headingPath: ['A'],
            prefix: 'The server ',
            suffix: ' four five six seven.',
            blockText: 'The server listens on port four five six seven.',
          })
        )
      );

      expect(location).toEqual({ status: 'located', ranges: [{ start: 3, end: 3 }] });
    });

    it('does not jump to a repeated passage when the quote left its edited block', () => {
      const markdown = [
        '# Guide',
        '',
        'The deployment guide describes the workflow in detail.',
        '',
        '## Summary',
        '',
        'Our final summary repeats every step of the process.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('every step', {
            prefix: 'The deployment guide explains ',
            suffix: ' in detail.',
            blockText: 'The deployment guide explains every step in detail.',
          })
        )
      );

      expect(location).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('does not jump to a repeated passage when the quote survives next to an edit', () => {
      // Scoring picks the repeated block because the edit breaks the prefix
      // right next to the quote; the block witness rejects it (overlap 0.538,
      // no containment), so it is Outdated rather than relocated.
      const markdown = [
        '# Guide',
        '',
        'The deployment guide describes every step in detail.',
        '',
        '## Summary',
        '',
        'Intro. Our summary repeats: deployment guide explains every step in detail with examples.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('every step', {
            prefix: 'The deployment guide explains ',
            suffix: ' in detail.',
            blockText: 'The deployment guide explains every step in detail.',
          })
        )
      );

      expect(location).toEqual({ status: 'outdated', snapshot: 'every step' });
    });

    it('reports Outdated when the annotated sentence moved to another paragraph', () => {
      const markdown = [
        '# Notes',
        '',
        'We must review everything before shipping it to customers.',
        '',
        '## Appendix',
        '',
        'Additional notes: document the release process carefully.',
        '',
      ].join('\n');

      const location = locateAnchorInSource(
        markdown,
        anchor(
          textSegment('document the release process', {
            prefix: 'We must ',
            suffix: ' before shipping it to customers.',
            blockText:
              'We must document the release process before shipping it to customers.',
          })
        )
      );

      expect(location).toEqual({
        status: 'outdated',
        snapshot: 'document the release process',
      });
    });
  });
});

import os from 'node:os';
import path from 'node:path';

// lib/client.mjs captures OPENMKVIEW_AGENT_CONFIG at import time, so the CLI
// modules must be loaded only after these assignments. Nothing below imports
// them statically; beforeAll does the dynamic import.
process.env.OPENMKVIEW_AGENT_CONFIG = path.join(
  os.tmpdir(),
  `omk-outdated-test-${process.pid}-does-not-exist.json`
);
process.env.OPENMKVIEW_URL = 'http://openmkview.test';

interface Call {
  method: string;
  url: string;
  body: any;
}

type Handler = (call: Call) => unknown;

let main: (argv: string[]) => Promise<void>;

let stdout: string[];
let stderr: string[];
let fetchCalls: Call[];
let originalFetch: typeof fetch;

const MARKDOWN = [
  '# Guide',
  '',
  'The quick brown fox jumps over the lazy dog.',
  '',
  'Second paragraph.',
  '',
].join('\n');

type Anchor = { version: number; segments: Record<string, unknown>[] };

const OUTDATED_ANCHOR: Anchor = {
  version: 1,
  segments: [
    {
      kind: 'text',
      blockHash: 'blk-gone',
      blockText: 'A paragraph that is no longer here.',
      blockType: 'p',
      headingPath: [],
      quote: 'no longer here',
      prefix: '',
      suffix: '',
    },
  ],
};

const MALFORMED_ANCHOR: Anchor = {
  version: 1,
  segments: [{ kind: 'text' }],
};

// A live Anchor for the first paragraph. The block hash must be the real one
// so show --context can find the block; it is filled in beforeAll.
let LIVE_ANCHOR: Anchor;

beforeAll(async () => {
  originalFetch = globalThis.fetch;
  const omk = (await import(
    '../../../../skills/openmkview-annotations/scripts/omk.mjs'
  )) as {
    parseMarkdownBlocks: (
      markdown: string
    ) => { id: string; type: string; text: string; headingPath: string[] }[];
  };
  const commands = (await import(
    '../../../../skills/openmkview-annotations/scripts/lib/commands.mjs'
  )) as {
    main: (argv: string[]) => Promise<void>;
  };

  const block = omk
    .parseMarkdownBlocks(MARKDOWN)
    .find(
      (candidate) =>
        candidate.text === 'The quick brown fox jumps over the lazy dog.'
    );
  if (!block) throw new Error('test fixture block not found');

  LIVE_ANCHOR = {
    version: 1,
    segments: [
      {
        kind: 'text',
        blockHash: block.id,
        blockText: block.text,
        blockType: block.type,
        headingPath: block.headingPath,
        quote: 'quick brown',
        prefix: 'The ',
        suffix: ' fox jumps over the lazy dog.',
      },
    ],
  };

  main = commands.main;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: any) => {
    stdout.push(String(chunk));
    return true;
  }) as any);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: any) => {
    stderr.push(String(chunk));
    return true;
  }) as any);
});

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status >= 200 && status < 300 ? 'OK' : 'Error',
    text: async () => JSON.stringify(data),
  };
}

function stubFetch(handler: Handler) {
  fetchCalls = [];
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const call: Call = {
      method: String(init.method ?? 'GET').toUpperCase(),
      url: String(input),
      body:
        init.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    fetchCalls.push(call);
    return handler(call);
  }) as typeof fetch;
}

function pathOf(call: Call) {
  return new URL(call.url).pathname;
}

function contentCalls() {
  return fetchCalls.filter((call) => pathOf(call) === '/api/files/content');
}

/* Mirrors omk.mjs's top-level catch so both streams can be asserted. */
async function runMain(argv: string[]) {
  try {
    await main(argv);
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({ error: (error as Error).message })}\n`
    );
    throw error;
  }
}

function stdoutJson() {
  return JSON.parse(stdout.join(''));
}

function stderrJson() {
  return JSON.parse(stderr.join(''));
}

function projectRow(id: number, name: string, projectPath: string) {
  return {
    id,
    name,
    path: projectPath,
    is_open: 1,
    created_at: '2026-11-18 12:46:30',
    last_opened_at: '2026-11-18 12:50:00',
  };
}

function annotationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    projectId: 1,
    relativePath: 'guide.md',
    snapshot: 'Old snapshot',
    resolved: false,
    createdAt: '2026-11-18 12:46:41',
    updatedAt: '2026-11-18 12:46:41',
    notes: [],
    anchor: LIVE_ANCHOR,
    ...overrides,
  };
}

interface HandlerOptions {
  projects?: ReturnType<typeof projectRow>[];
  fileRows?: ReturnType<typeof annotationRow>[];
  manageRows?: ReturnType<typeof annotationRow>[];
  content?: string;
  contentFails?: boolean;
}

function handlerFor(options: HandlerOptions = {}): Handler {
  const projects = options.projects ?? [projectRow(1, 'docs', '/work/docs')];
  const fileRows = options.fileRows ?? [annotationRow()];
  const manageRows = options.manageRows ?? fileRows;

  return (call: Call) => {
    const pathname = pathOf(call);

    if (call.method === 'GET' && pathname === '/api/projects') {
      return jsonResponse(projects);
    }
    if (call.method === 'GET' && pathname === '/api/annotations/manage') {
      return jsonResponse(manageRows);
    }
    if (call.method === 'GET' && pathname === '/api/annotations') {
      return jsonResponse(fileRows);
    }
    if (call.method === 'GET' && pathname === '/api/files/content') {
      if (options.contentFails) {
        return jsonResponse({ error: 'cannot read file' }, 500);
      }
      return jsonResponse({ content: options.content ?? MARKDOWN });
    }

    throw new Error(`Unexpected request: ${call.method} ${pathname}`);
  };
}

const GUIDE = '/work/docs/guide.md';

describe('list --file outdated judgment', () => {
  it('adds outdated true/false to every row and fetches the file once', async () => {
    stubFetch(
      handlerFor({
        fileRows: [
          annotationRow({ id: 7, anchor: LIVE_ANCHOR }),
          annotationRow({ id: 8, anchor: OUTDATED_ANCHOR }),
        ],
      })
    );

    await runMain(['list', '--file', GUIDE]);

    const rows = stdoutJson();
    expect(rows.map((row: any) => row.id)).toEqual([7, 8]);
    expect(rows.map((row: any) => row.outdated)).toEqual([false, true]);
    expect(rows.every((row: any) => 'outdated' in row)).toBe(true);
    expect(contentCalls()).toHaveLength(1);
  });

  it('keeps only outdated rows with --outdated', async () => {
    stubFetch(
      handlerFor({
        fileRows: [
          annotationRow({ id: 7, anchor: LIVE_ANCHOR }),
          annotationRow({ id: 8, anchor: OUTDATED_ANCHOR }),
        ],
      })
    );

    await runMain(['list', '--file', GUIDE, '--outdated']);

    const rows = stdoutJson();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 8, outdated: true });
  });

  it('rejects --outdated without --file before any request', async () => {
    stubFetch(handlerFor());

    await expect(runMain(['list', '--outdated'])).rejects.toThrow(
      /--outdated requires --file/
    );
    expect(fetchCalls).toEqual([]);
    expect(stdout.join('')).toBe('');
    expect(stderrJson().error).toMatch(/--outdated requires --file/);
  });

  it('sets every row to null when the file cannot be read, and succeeds', async () => {
    stubFetch(
      handlerFor({
        contentFails: true,
        fileRows: [
          annotationRow({ id: 7, anchor: LIVE_ANCHOR }),
          annotationRow({ id: 8, anchor: OUTDATED_ANCHOR }),
        ],
      })
    );

    await runMain(['list', '--file', GUIDE]);

    const rows = stdoutJson();
    expect(rows.map((row: any) => row.outdated)).toEqual([null, null]);
    expect(stderr.join('')).toBe('');
  });

  it('excludes null rows with --outdated', async () => {
    stubFetch(
      handlerFor({
        contentFails: true,
        fileRows: [annotationRow({ id: 7, anchor: OUTDATED_ANCHOR })],
      })
    );

    await runMain(['list', '--file', GUIDE, '--outdated']);

    expect(stdoutJson()).toEqual([]);
  });

  it('fetches the file exactly once for many rows', async () => {
    stubFetch(
      handlerFor({
        fileRows: [
          annotationRow({ id: 7, anchor: LIVE_ANCHOR }),
          annotationRow({ id: 8, anchor: OUTDATED_ANCHOR }),
          annotationRow({ id: 9, anchor: MALFORMED_ANCHOR }),
        ],
      })
    );

    await runMain(['list', '--file', GUIDE]);

    expect(contentCalls()).toHaveLength(1);
    expect(stdoutJson().map((row: any) => row.outdated)).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('fetches nothing when the list is empty', async () => {
    stubFetch(handlerFor({ fileRows: [] }));

    await runMain(['list', '--file', GUIDE]);

    expect(stdoutJson()).toEqual([]);
    expect(contentCalls()).toHaveLength(0);
  });

  it('treats a legacy anchor with a malformed segment as outdated', async () => {
    stubFetch(
      handlerFor({ fileRows: [annotationRow({ id: 7, anchor: MALFORMED_ANCHOR })] })
    );

    await runMain(['list', '--file', GUIDE]);

    expect(stdoutJson()).toEqual([
      expect.objectContaining({ id: 7, outdated: true }),
    ]);
  });
});

describe('project-wide list', () => {
  it('has no outdated field and does not read the file', async () => {
    stubFetch(handlerFor({ manageRows: [annotationRow({ id: 7 })] }));

    await runMain(['list', '--project', '1']);

    const rows = stdoutJson();
    expect(rows).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(rows[0], 'outdated')).toBe(
      false
    );
    expect(contentCalls()).toHaveLength(0);
  });
});

describe('show outdated judgment', () => {
  it('carries the field and fetches the file once without --context', async () => {
    stubFetch(handlerFor({ manageRows: [annotationRow({ id: 7, anchor: LIVE_ANCHOR })] }));

    await runMain(['show', '7']);

    const result = stdoutJson();
    expect(result).toMatchObject({ id: 7, outdated: false });
    expect(contentCalls()).toHaveLength(1);
    expect(result).not.toHaveProperty('context');
  });

  it('carries the field and fetches the file once with --context', async () => {
    stubFetch(handlerFor({ manageRows: [annotationRow({ id: 7, anchor: LIVE_ANCHOR })] }));

    await runMain(['show', '7', '--context', '1']);

    const result = stdoutJson();
    expect(result).toMatchObject({ id: 7, outdated: false });
    expect(Array.isArray(result.context)).toBe(true);
    expect(result.context.length).toBeGreaterThan(0);
    expect(result.context.some((block: any) => block.anchor === true)).toBe(
      true
    );
    expect(contentCalls()).toHaveLength(1);
  });

  it('sets outdated to null when the file cannot be read', async () => {
    stubFetch(
      handlerFor({
        contentFails: true,
        manageRows: [annotationRow({ id: 7, anchor: LIVE_ANCHOR })],
      })
    );

    await runMain(['show', '7', '--context', '1']);

    expect(stdoutJson()).toMatchObject({ id: 7, outdated: null, context: null });
  });
});

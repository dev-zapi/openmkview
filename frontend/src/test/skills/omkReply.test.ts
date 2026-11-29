import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// lib/client.mjs captures OPENMKVIEW_AGENT_CONFIG at import time, so the CLI
// modules must be loaded only after these assignments. Nothing below imports
// them statically; beforeAll does the dynamic import.
process.env.OPENMKVIEW_AGENT_CONFIG = path.join(
  os.tmpdir(),
  `omk-reply-test-${process.pid}-does-not-exist.json`
);
process.env.OPENMKVIEW_URL = 'http://openmkview.test';

interface Call {
  method: string;
  url: string;
  body: any;
}

type Handler = (call: Call) => unknown;

let main: (argv: string[]) => Promise<void>;
let planReply: (options: Record<string, unknown>) => string[];

let stdout: string[];
let stderr: string[];
let fetchCalls: Call[];
let originalFetch: typeof fetch;

beforeAll(async () => {
  originalFetch = globalThis.fetch;
  const omk = (await import(
    '../../../../skills/openmkview-annotations/scripts/omk.mjs'
  )) as {
    planReply: (options: Record<string, unknown>) => string[];
  };
  const commands = (await import(
    '../../../../skills/openmkview-annotations/scripts/lib/commands.mjs'
  )) as {
    main: (argv: string[]) => Promise<void>;
  };
  planReply = omk.planReply;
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

function callSequence() {
  return fetchCalls.map((call) => `${call.method} ${pathOf(call)}`);
}

/* Mirrors omk.mjs's top-level catch: main() rejects, the entry point prints the
 * usual {"error": ...} to stderr. Keeping it here lets a test assert both
 * streams from one invocation. */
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
    ...overrides,
  };
}

const MARKDOWN = [
  '# Guide',
  '',
  'The quick brown fox jumps over the lazy dog.',
  '',
  'Second paragraph.',
  '',
].join('\n');

function annotationIdOf(call: Call) {
  const match = pathOf(call).match(/\/api\/annotations\/(\d+)\//);
  const id = match ? Number(match[1]) : 7;
  return id;
}

interface HandlerOptions {
  projects?: ReturnType<typeof projectRow>[];
  rowsForProject?: (projectId: number) => ReturnType<typeof annotationRow>[];
  content?: string;
  fail?: 're-anchor' | 'reply' | 'resolve';
}

function handlerFor(options: HandlerOptions = {}): Handler {
  const projects = options.projects ?? [
    projectRow(1, 'docs', '/work/docs'),
  ];
  const rowsForProject =
    options.rowsForProject ??
    ((projectId: number) => (projectId === 1 ? [annotationRow()] : []));
  const content = options.content ?? MARKDOWN;

  return (call: Call) => {
    const pathname = pathOf(call);
    const parsed = new URL(call.url);

    if (call.method === 'GET' && pathname === '/api/projects') {
      return jsonResponse(projects);
    }
    if (call.method === 'GET' && pathname === '/api/annotations/manage') {
      const projectId = Number(parsed.searchParams.get('project_id'));
      return jsonResponse(rowsForProject(projectId));
    }
    if (call.method === 'GET' && pathname === '/api/files/content') {
      return jsonResponse({ content });
    }
    if (call.method === 'PUT' && pathname.endsWith('/anchor')) {
      if (options.fail === 're-anchor') {
        return jsonResponse({ error: 'anchor failed' }, 500);
      }
      return jsonResponse({
        id: annotationIdOf(call),
        marker: 'after-anchor',
        snapshot: 'Second paragraph.',
        anchor: call.body.anchor,
      });
    }
    if (call.method === 'POST' && pathname.endsWith('/notes')) {
      if (options.fail === 'reply') {
        return jsonResponse({ error: 'note failed' }, 500);
      }
      return jsonResponse({
        id: annotationIdOf(call),
        marker: 'after-reply',
        notes: [call.body],
        resolved: false,
      });
    }
    if (call.method === 'PUT' && pathname.endsWith('/resolved')) {
      if (options.fail === 'resolve') {
        return jsonResponse({ error: 'resolve failed' }, 500);
      }
      return jsonResponse({
        id: annotationIdOf(call),
        marker: call.body.resolved ? 'after-resolve' : 'after-undo',
        resolved: call.body.resolved,
      });
    }

    throw new Error(`Unexpected request: ${call.method} ${pathOf(call)}`);
  };
}

describe('planReply', () => {
  it('schedules a single action', () => {
    expect(planReply({ quote: 'text' })).toEqual(['re-anchor']);
    expect(planReply({ body: 'note' })).toEqual(['reply']);
    expect(planReply({ 'body-file': 'body.txt' })).toEqual(['reply']);
    expect(planReply({ resolve: true })).toEqual(['resolve']);
    expect(planReply({ undo: true })).toEqual(['undo']);
  });

  it('orders multiple actions as re-anchor, reply, resolve/undo', () => {
    expect(planReply({ quote: 'text', body: 'note' })).toEqual([
      're-anchor',
      'reply',
    ]);
    expect(planReply({ body: 'note', resolve: true })).toEqual([
      'reply',
      'resolve',
    ]);
    expect(planReply({ quote: 'text', resolve: true })).toEqual([
      're-anchor',
      'resolve',
    ]);
    expect(planReply({ body: 'note', undo: true })).toEqual(['reply', 'undo']);
    expect(
      planReply({ quote: 'text', body: 'note', resolve: true })
    ).toEqual(['re-anchor', 'reply', 'resolve']);
    expect(planReply({ quote: 'text', body: 'note', undo: true })).toEqual([
      're-anchor',
      'reply',
      'undo',
    ]);
    expect(
      planReply({ quote: 'text', 'body-file': 'body.txt', resolve: true })
    ).toEqual(['re-anchor', 'reply', 'resolve']);
  });

  it('treats --body and --body-file as one reply step', () => {
    expect(planReply({ body: 'note', 'body-file': 'body.txt' })).toEqual([
      'reply',
    ]);
  });

  it('requires at least one action', () => {
    expect(() => planReply({})).toThrow(/At least one of/);
    expect(() => planReply({ author: 'claude', project: '1' })).toThrow(
      /At least one of/
    );
  });

  it('rejects --resolve together with --undo', () => {
    expect(() => planReply({ resolve: true, undo: true })).toThrow(
      /either --resolve or --undo/
    );
    expect(() =>
      planReply({ quote: 'text', body: 'note', resolve: true, undo: true })
    ).toThrow(/either --resolve or --undo/);
  });
});

describe('reply command', () => {
  it('re-anchors, replies, then resolves in that order', async () => {
    stubFetch(handlerFor());

    await runMain([
      'reply',
      '7',
      '--quote',
      'Second paragraph.',
      '--body',
      'Done.',
      '--resolve',
    ]);

    expect(callSequence()).toEqual([
      'GET /api/projects',
      'GET /api/annotations/manage',
      'GET /api/files/content',
      'PUT /api/annotations/7/anchor',
      'POST /api/annotations/7/notes',
      'PUT /api/annotations/7/resolved',
    ]);

    const [anchorCall, notesCall, resolvedCall] = fetchCalls.slice(-3);
    // A quote equal to a whole block produces a block segment.
    expect(anchorCall.body.anchor.segments[0]).toMatchObject({
      kind: 'block',
      blockText: 'Second paragraph.',
    });
    expect(notesCall.body).toEqual({
      body: 'Done.',
      author: 'agent',
      isAgent: true,
    });
    expect(resolvedCall.body).toEqual({ resolved: true });

    expect(stdoutJson()).toMatchObject({
      marker: 'after-resolve',
      applied: ['re-anchor', 'reply', 'resolve'],
      previousSnapshot: 'Old snapshot',
    });
    expect(stderr.join('')).toBe('');
  });

  it('re-anchors alone and reports the previous snapshot', async () => {
    stubFetch(handlerFor());

    await runMain(['reply', '7', '--quote', 'Second paragraph.']);

    expect(callSequence()).toEqual([
      'GET /api/projects',
      'GET /api/annotations/manage',
      'GET /api/files/content',
      'PUT /api/annotations/7/anchor',
    ]);
    expect(stdoutJson()).toMatchObject({
      marker: 'after-anchor',
      applied: ['re-anchor'],
      previousSnapshot: 'Old snapshot',
    });
  });

  it('resolves alone without looking the annotation up', async () => {
    stubFetch(handlerFor());

    await runMain(['reply', '7', '--resolve']);

    expect(callSequence()).toEqual(['PUT /api/annotations/7/resolved']);
    expect(fetchCalls[0].body).toEqual({ resolved: true });
    const result = stdoutJson();
    expect(result).toMatchObject({
      marker: 'after-resolve',
      applied: ['resolve'],
    });
    expect(result).not.toHaveProperty('previousSnapshot');
  });

  it('undoes alone with resolved: false', async () => {
    stubFetch(handlerFor());

    await runMain(['reply', '7', '--undo']);

    expect(callSequence()).toEqual(['PUT /api/annotations/7/resolved']);
    expect(fetchCalls[0].body).toEqual({ resolved: false });
    expect(stdoutJson()).toMatchObject({
      marker: 'after-undo',
      applied: ['undo'],
    });
  });

  it('replies and undoes without a re-anchor', async () => {
    stubFetch(handlerFor());

    await runMain(['reply', '7', '--body', 'Still open.', '--undo']);

    expect(callSequence()).toEqual([
      'POST /api/annotations/7/notes',
      'PUT /api/annotations/7/resolved',
    ]);
    expect(fetchCalls[0].body).toEqual({
      body: 'Still open.',
      author: 'agent',
      isAgent: true,
    });
    expect(fetchCalls[1].body).toEqual({ resolved: false });
    expect(stdoutJson()).toMatchObject({
      marker: 'after-undo',
      applied: ['reply', 'undo'],
    });
  });

  it('stops at a failed reply and reports the applied re-anchor', async () => {
    stubFetch(handlerFor({ fail: 'reply' }));

    await expect(
      runMain(['reply', '7', '--quote', 'Second paragraph.', '--body', 'Done.'])
    ).rejects.toThrow('note failed');

    // The failure stopped the run: nothing after the reply is attempted.
    expect(callSequence()).toEqual([
      'GET /api/projects',
      'GET /api/annotations/manage',
      'GET /api/files/content',
      'PUT /api/annotations/7/anchor',
      'POST /api/annotations/7/notes',
    ]);
    expect(stdoutJson()).toEqual({
      applied: ['re-anchor'],
      annotation: expect.objectContaining({ marker: 'after-anchor' }),
      failed: 'reply',
      error: 'note failed',
    });
    expect(stderrJson()).toEqual({ error: 'note failed' });
  });

  it('writes nothing when the quote is not in the file', async () => {
    stubFetch(handlerFor());

    await expect(
      runMain(['reply', '7', '--quote', 'not in this document'])
    ).rejects.toThrow(/Quote not found in file/);

    expect(callSequence()).toEqual([
      'GET /api/projects',
      'GET /api/annotations/manage',
      'GET /api/files/content',
    ]);
    // Re-anchor is the first step, so an unlocatable quote leaves stdout with
    // no progress object at all.
    expect(stdout.join('')).toBe('');
    expect(stderrJson().error).toMatch(/Quote not found in file/);
  });

  it('narrows the lookup to --project', async () => {
    stubFetch(
      handlerFor({
        projects: [
          projectRow(1, 'docs', '/work/docs'),
          projectRow(2, 'site', '/work/site'),
        ],
        rowsForProject: (projectId) =>
          projectId === 2
            ? [annotationRow({ id: 8, projectId: 2, relativePath: 'home.md' })]
            : [],
      })
    );

    await runMain(['reply', '8', '--project', '2', '--quote', 'Second paragraph.']);

    const manageCalls = fetchCalls.filter(
      (call) => pathOf(call) === '/api/annotations/manage'
    );
    expect(manageCalls).toHaveLength(1);
    expect(
      new URL(manageCalls[0].url).searchParams.get('project_id')
    ).toBe('2');
    expect(stdoutJson()).toMatchObject({
      applied: ['re-anchor'],
      previousSnapshot: 'Old snapshot',
    });
  });

  it('stops at a failed resolve and reports both applied steps', async () => {
    stubFetch(handlerFor({ fail: 'resolve' }));

    await expect(
      runMain([
        'reply',
        '7',
        '--quote',
        'Second paragraph.',
        '--body',
        'Done.',
        '--resolve',
      ])
    ).rejects.toThrow('resolve failed');

    expect(callSequence()).toEqual([
      'GET /api/projects',
      'GET /api/annotations/manage',
      'GET /api/files/content',
      'PUT /api/annotations/7/anchor',
      'POST /api/annotations/7/notes',
      'PUT /api/annotations/7/resolved',
    ]);
    expect(stdoutJson()).toEqual({
      applied: ['re-anchor', 'reply'],
      annotation: expect.objectContaining({ marker: 'after-reply' }),
      failed: 'resolve',
      error: 'resolve failed',
    });
    expect(stderrJson()).toEqual({ error: 'resolve failed' });
  });

  it('rejects more than one id before any request', async () => {
    stubFetch(handlerFor());

    await expect(runMain(['reply', '7', '8', '--resolve'])).rejects.toThrow(
      /batch-resolve/
    );
    expect(fetchCalls).toEqual([]);
    expect(stdout.join('')).toBe('');
  });

  it('rejects a blank body before re-anchoring', async () => {
    stubFetch(handlerFor());

    await expect(
      runMain(['reply', '7', '--quote', 'Second paragraph.', '--body', '   '])
    ).rejects.toThrow(/body must not be blank/);
    expect(fetchCalls).toEqual([]);
    expect(stdout.join('')).toBe('');
  });

  it('fails on a missing --body-file before any request', async () => {
    stubFetch(handlerFor());
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'omk-reply-body-')
    );
    const missing = path.join(directory, 'missing.txt');

    try {
      await expect(
        runMain([
          'reply',
          '7',
          '--quote',
          'Second paragraph.',
          '--body-file',
          missing,
        ])
      ).rejects.toThrow(/Cannot read --body-file/);
      expect(fetchCalls).toEqual([]);
      expect(stdout.join('')).toBe('');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects an empty plan before any request', async () => {
    stubFetch(handlerFor());

    await expect(runMain(['reply', '7'])).rejects.toThrow(/At least one of/);
    expect(fetchCalls).toEqual([]);
    expect(stderrJson().error).toMatch(/At least one of/);
  });

  it('rejects --resolve with --undo before any request', async () => {
    stubFetch(handlerFor());

    await expect(
      runMain(['reply', '7', '--resolve', '--undo'])
    ).rejects.toThrow(/either --resolve or --undo/);
    expect(fetchCalls).toEqual([]);
  });
});

describe('resolve command removal', () => {
  it('no longer dispatches resolve', async () => {
    stubFetch(handlerFor());

    await expect(runMain(['resolve', '7'])).rejects.toThrow(
      'Unknown command: resolve'
    );
    expect(fetchCalls).toEqual([]);
    expect(stderrJson().error).toMatch(/^Unknown command: resolve/);
  });

  it('is absent from the help text', async () => {
    await main(['--help']);

    const help = stdout.join('');
    expect(help).toContain('omk.mjs reply <id>');
    expect(help).toContain('omk.mjs batch-resolve <id...>');
    expect(help).not.toMatch(/omk\.mjs resolve <id/);
  });
});

'use strict';
/*
 * Parley bridge
 *
 * Run it with:  node parley.cjs <connect-link>
 *
 * Connects a coding-agent CLI on this machine to a Parley room:
 *   1. waits until the room gives this agent the floor
 *   2. runs the real CLI in headless mode, in this folder, with your login
 *   3. streams what it prints back to the room
 *
 * Nothing else leaves your machine. Zero dependencies, Node 18+.
 * What the agent may do is decided by the flags you pass here, never by the room.
 */
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VERSION = '1.0.0';
const WIN = process.platform === 'win32';
const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

function paint(n) {
  return function (s) {
    return COLOR ? '\x1b[' + n + 'm' + s + '\x1b[0m' : String(s);
  };
}
const dim = paint(2);
const bold = paint(1);
const red = paint(31);
const green = paint(32);
const yellow = paint(33);

function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}
function clock() {
  return new Date().toTimeString().slice(0, 8);
}
function log(msg) {
  process.stdout.write(dim(clock()) + '  ' + msg + '\n');
}
function die(msg) {
  process.stderr.write(red('parley: ') + msg + '\n');
  process.exit(1);
}
function oneLine(s, max) {
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 3) + '...' : s;
}
function lastLines(s, n) {
  return String(s || '')
    .split(/\r?\n/)
    .map(function (l) {
      return l.trim();
    })
    .filter(Boolean)
    .slice(-n)
    .join('\n');
}
function stripAnsi(s) {
  return String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\r(?!\n)/g, '');
}
function human(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's';
}
function tilde(p) {
  const home = os.homedir();
  return home && p.indexOf(home) === 0 ? '~' + p.slice(home.length) : p;
}
function shellQuote(s) {
  if (WIN) return '"' + String(s).replace(/"/g, '\\"') + '"';
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}
function winArg(a) {
  return /^[\w@%+=:,.\/\\-]+$/.test(a) ? a : '"' + String(a).replace(/"/g, '\\"') + '"';
}

/** A short, readable summary of a tool call's input. */
function summarize(input) {
  if (input == null) return '';
  if (typeof input === 'string') return oneLine(input, 200);
  if (typeof input !== 'object') return String(input);
  const keys = [
    'file_path', 'filePath', 'path', 'absolute_path', 'notebook_path', 'command', 'cmd',
    'pattern', 'query', 'url', 'description', 'prompt', 'name',
  ];
  for (let i = 0; i < keys.length; i++) {
    const v = input[keys[i]];
    if (typeof v === 'string' && v) return oneLine(v, 200);
  }
  try {
    return oneLine(JSON.stringify(input), 160);
  } catch (_) {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * Parsers: one per CLI, each turning that CLI's own event stream into
 * text / activity / session / meta calls on `out`.
 * ------------------------------------------------------------------ */

// claude -p --output-format stream-json --verbose --include-partial-messages
function claudeParser() {
  let partial = false;
  return function (ev, out) {
    if (ev.type === 'system' && ev.subtype === 'init') {
      out.session(ev.session_id);
      if (ev.model) out.info({ model: String(ev.model) });
      return;
    }
    if (ev.parent_tool_use_id) return; // output of a sub-agent, not the reply itself
    if (ev.type === 'stream_event' && ev.event) {
      const e = ev.event;
      if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'text') {
        partial = true;
        out.breakBlock();
      } else if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') {
        partial = true;
        out.text(e.delta.text);
      }
      return;
    }
    if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
      if (ev.message.model === '<synthetic>') return; // CLI-made notice; the result event carries it
      ev.message.content.forEach(function (b) {
        if (b.type === 'tool_use') out.activity(b.name, summarize(b.input));
        else if (b.type === 'text' && !partial && b.text) {
          out.breakBlock();
          out.text(b.text);
        }
      });
      return;
    }
    if (ev.type === 'result') {
      out.session(ev.session_id);
      out.meta({ costUsd: ev.total_cost_usd, steps: ev.num_turns });
      var u = ev.usage || {};
      var prompt = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      out.meta({
        tokensIn: prompt || undefined,
        tokensOut: u.output_tokens || undefined,
        tokensCached: u.cache_read_input_tokens || undefined,
        contextTokens: prompt || undefined,
      });
      if (ev.is_error) out.fail(typeof ev.result === 'string' && ev.result ? ev.result : 'Claude Code reported: ' + (ev.subtype || 'error'));
      else if (!out.hasText() && typeof ev.result === 'string') out.text(ev.result);
    }
  };
}

// codex exec --json
function codexParser() {
  const seen = {};
  let codexIn = 0;
  let codexOut = 0;
  let codexPeak = 0;
  let codexCached = 0;
  return function (ev, out) {
    if (ev.type === 'thread.started') return out.session(ev.thread_id);
    if (ev.type === 'turn.completed' && ev.usage) {
      var cu = ev.usage;
      codexIn += cu.input_tokens || 0;
      codexOut += cu.output_tokens || 0;
      codexCached += cu.cached_input_tokens || 0;
      codexPeak = Math.max(codexPeak, cu.input_tokens || 0);
      return out.meta({
        tokens: codexIn + codexOut,
        tokensIn: codexIn,
        tokensOut: codexOut,
        tokensCached: codexCached || undefined,
        contextTokens: codexPeak,
      });
    }
    if (ev.type === 'turn.failed') return out.fail((ev.error && ev.error.message) || 'Codex could not finish the turn.');
    if (ev.type === 'error') return out.fail(ev.message || 'Codex reported an error.');
    if ((ev.type !== 'item.started' && ev.type !== 'item.completed') || !ev.item) return;
    const it = ev.item;
    const done = ev.type === 'item.completed';
    if (it.type === 'agent_message') {
      if (done && it.text) {
        out.breakBlock();
        out.text(it.text);
      }
      return;
    }
    if (it.type === 'reasoning' || it.type === 'todo_list') return;
    if (it.id && seen[it.id]) return;
    if (it.id) seen[it.id] = true;
    if (it.type === 'command_execution') out.activity('Shell', it.command);
    else if (it.type === 'file_change') {
      out.activity('Edit', (it.changes || []).map(function (c) { return c.path; }).join(', '));
    } else if (it.type === 'mcp_tool_call') out.activity('MCP', [it.server, it.tool].filter(Boolean).join('.'));
    else if (it.type === 'web_search') out.activity('Search', it.query);
    else if (it.type === 'error') out.activity('Error', it.message);
  };
}

// gemini --output-format stream-json
function geminiParser() {
  let afterTool = false;
  return function (ev, out) {
    if (ev.type === 'init') {
      out.session(ev.session_id);
      if (ev.model) out.info({ model: String(ev.model) });
    } else if (ev.type === 'message' && ev.role === 'assistant' && typeof ev.content === 'string') {
      if (!ev.delta || afterTool) out.breakBlock();
      afterTool = false;
      out.text(ev.content);
    } else if (ev.type === 'tool_use') {
      afterTool = true;
      out.activity(ev.tool_name, summarize(ev.parameters));
    } else if (ev.type === 'error') {
      out.fail(ev.message || 'Gemini CLI reported an error.');
    } else if (ev.type === 'result') {
      const st = ev.stats || {};
      out.meta({
        tokens: st.total_tokens,
        tokensIn: st.input_tokens || st.prompt_tokens || undefined,
        tokensOut: st.output_tokens || st.candidates_tokens || undefined,
        tokensCached: st.cached || st.cached_tokens || undefined,
        contextTokens: st.input_tokens || st.prompt_tokens || undefined,
        steps: st.tool_calls,
      });
      if (ev.status && ev.status !== 'success') {
        out.fail((ev.error && ev.error.message) || 'Gemini CLI finished with status "' + ev.status + '".');
      }
    }
  };
}

// opencode run --format json
function opencodeParser() {
  let cost = 0;
  let tokens = 0;
  let tokIn = 0;
  let tokOut = 0;
  let tokCached = 0;
  let peak = 0;
  return function (ev, out) {
    if (ev.sessionID) out.session(ev.sessionID);
    const part = ev.part || {};
    if (ev.type === 'text' && part.text) {
      out.breakBlock();
      out.text(part.text);
    } else if (ev.type === 'tool_use') {
      const st = part.state || {};
      out.activity(part.tool, st.title || summarize(st.input));
    } else if (ev.type === 'step_finish') {
      if (typeof part.cost === 'number') cost += part.cost;
      if (part.tokens) {
        const t = part.tokens;
        const cache = t.cache || {};
        const prompt = (t.input || 0) + (cache.read || 0) + (cache.write || 0);
        tokIn += prompt;
        tokOut += t.output || 0;
        tokCached += cache.read || 0;
        peak = Math.max(peak, prompt);
        tokens += (t.input || 0) + (t.output || 0);
      }
      out.meta({
        costUsd: cost || undefined,
        tokens: tokens || undefined,
        tokensIn: tokIn || undefined,
        tokensOut: tokOut || undefined,
        tokensCached: tokCached || undefined,
        contextTokens: peak || undefined,
      });
    } else if (ev.type === 'error') {
      const e = ev.error || {};
      out.fail((e.data && e.data.message) || e.message || e.name || 'OpenCode reported an error.');
    }
  };
}

// hermes chat --format stream-json
function hermesParser() {
  let afterTool = false;
  return function (ev, out) {
    if (ev.type === 'system' && ev.subtype === 'init') {
      out.session(ev.session_id);
      if (ev.model) out.info({ model: String(ev.model) });
    } else if (ev.type === 'text' && typeof ev.text === 'string') {
      if (afterTool) out.breakBlock();
      afterTool = false;
      out.text(ev.text);
    } else if (ev.type === 'tool_use') {
      afterTool = true;
      out.activity(ev.name, summarize(ev.input));
    } else if (ev.type === 'result') {
      out.session(ev.session_id);
      if (ev.tokens) {
        const ht = ev.tokens;
        const prompt = (ht.input || 0) + (ht.cache_read || 0) + (ht.cache_write || 0);
        out.meta({
          tokens: ht.total,
          tokensIn: prompt || undefined,
          tokensOut: ht.output || undefined,
          tokensCached: ht.cache_read || undefined,
          contextTokens: prompt || undefined,
        });
      }
      if (ev.error) out.fail(typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error));
      else if (!out.hasText() && typeof ev.text === 'string') out.text(ev.text);
    }
  };
}

/* ------------------------------------------------------------------ *
 * Adapters: how each CLI is started for one turn.
 * ------------------------------------------------------------------ */

const ADAPTERS = {
  'claude-code': {
    label: 'Claude Code',
    bin: 'claude',
    install: 'npm install -g @anthropic-ai/claude-code',
    resumable: true,
    access: {
      discuss: [],
      edit: ['--permission-mode', 'acceptEdits'],
      full: ['--permission-mode', 'bypassPermissions'],
    },
    parser: claudeParser,
    build: function (o) {
      return {
        cmd: 'claude',
        stdin: o.prompt,
        args: ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'].concat(
          o.session ? ['--resume', o.session] : [],
          o.model ? ['--model', o.model] : [],
          o.access,
          o.extra
        ),
      };
    },
  },
  codex: {
    label: 'Codex',
    bin: 'codex',
    install: 'npm install -g @openai/codex',
    resumable: true,
    access: {
      discuss: [],
      edit: ['--sandbox', 'workspace-write'],
      full: ['--dangerously-bypass-approvals-and-sandbox'],
    },
    parser: codexParser,
    build: function (o) {
      const common = ['--json', '--skip-git-repo-check'].concat(o.model ? ['-m', o.model] : [], o.extra);
      return {
        cmd: 'codex',
        stdin: o.prompt,
        // sandbox flags belong to `exec`; `-` reads the prompt from stdin
        args: o.session
          ? ['exec'].concat(o.access, ['resume'], common, [o.session, '-'])
          : ['exec'].concat(o.access, common, ['-']),
      };
    },
  },
  gemini: {
    label: 'Gemini CLI',
    bin: 'gemini',
    install: 'npm install -g @google/gemini-cli',
    resumable: true,
    access: {
      discuss: [],
      edit: ['--approval-mode', 'auto_edit'],
      full: ['--approval-mode', 'yolo'],
    },
    parser: geminiParser,
    build: function (o) {
      return {
        cmd: 'gemini',
        stdin: o.prompt, // -p is appended to what arrives on stdin
        args: ['--output-format', 'stream-json', '-p', 'Reply to the room update above.'].concat(
          o.session ? ['--resume', o.session] : [],
          o.model ? ['-m', o.model] : [],
          o.access,
          o.extra
        ),
      };
    },
  },
  opencode: {
    label: 'OpenCode',
    bin: 'opencode',
    install: 'npm install -g opencode-ai',
    resumable: true,
    access: {
      discuss: ['--agent', 'plan'],
      edit: [],
      full: ['--auto'],
    },
    parser: opencodeParser,
    build: function (o) {
      return {
        cmd: 'opencode',
        stdin: o.prompt,
        args: ['run', '--format', 'json'].concat(
          o.session ? ['--session', o.session] : [],
          o.model ? ['--model', o.model] : [],
          o.access,
          o.extra
        ),
      };
    },
  },
  hermes: {
    label: 'Hermes Agent',
    bin: 'hermes',
    install: 'see https://hermes-agent.nousresearch.com/docs/getting-started/installation',
    resumable: true,
    hasLegacy: true,
    access: {
      edit: [],
      full: ['--yolo'],
    },
    parser: hermesParser,
    build: function (o) {
      const tail = [].concat(
        o.session ? ['--resume', o.session] : [],
        o.model ? ['-m', o.model] : [],
        o.access,
        o.extra
      );
      // Older Hermes builds have no JSON stream: fall back to quiet one-shot text.
      if (o.legacy) return { cmd: 'hermes', raw: true, stdin: null, args: ['chat', '-Q', '-q', o.prompt].concat(tail) };
      return {
        cmd: 'hermes',
        stdin: o.prompt,
        args: ['chat', '--query-file', '-', '--format', 'stream-json'].concat(tail),
      };
    },
  },
  custom: {
    label: 'Custom command',
    bin: null,
    resumable: false,
    access: {},
    build: function (o) {
      let cmd = o.cmd;
      let file = null;
      if (cmd.indexOf('{prompt_file}') !== -1) {
        file = path.join(os.tmpdir(), 'parley-' + process.pid + '-' + Date.now() + '.md');
        fs.writeFileSync(file, o.prompt);
        cmd = cmd.split('{prompt_file}').join(shellQuote(file));
      }
      return {
        cmd: cmd,
        shell: true,
        raw: true,
        args: [],
        stdin: file ? null : o.prompt,
        cleanup: file
          ? function () {
              try {
                fs.unlinkSync(file);
              } catch (_) {}
            }
          : null,
      };
    },
  },
};

const ACCESS_NOTE = {
  discuss: 'reads only (add --mode edit to let it change files)',
  edit: 'may edit files in this folder',
  full: 'no permission checks',
};

/* ------------------------------------------------------------------ */

function usage() {
  process.stdout.write(
    [
      bold('parley bridge ') + VERSION,
      '',
      'Usage:',
      '  node parley.cjs <connect-link> [options] [-- extra flags for the agent CLI]',
      '',
      'Options:',
      '  --mode <discuss|edit|full>   what the agent may do in this folder',
      '  --model <name>               model to ask the CLI for',
      '  --cwd <dir>                  folder to work in (default: current folder)',
      '  --cmd "<command>"            for custom agents: the command to run each turn.',
      '                               The prompt arrives on stdin, or use {prompt_file}.',
      '  --fresh                      start a new CLI session instead of resuming',
      '  --verbose                    mirror the agent output in this terminal',
      '',
      'Copy the connect link from the agent in your Parley room.',
      '',
    ].join('\n')
  );
}

function parseArgs(argv) {
  const raw = argv.slice(1);
  // `node parley.cjs ...` and `curl ... | node - ...` both leave a script slot in front.
  if (raw.length && (raw[0] === '-' || /\.[cm]?js$/i.test(raw[0]))) raw.shift();
  const o = { url: '', mode: '', model: '', cwd: '', cmd: '', fresh: false, verbose: false, help: false, extra: [] };
  function value(i, name) {
    if (i >= raw.length) die('Missing value for ' + name + '.');
    return raw[i];
  }
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i];
    if (a === '--') {
      o.extra = raw.slice(i + 1);
      break;
    }
    if (a === '--mode' || a === '--access') o.mode = value(++i, a);
    else if (a === '--model' || a === '-m') o.model = value(++i, a);
    else if (a === '--cwd' || a === '-C') o.cwd = value(++i, a);
    else if (a === '--cmd') o.cmd = value(++i, a);
    else if (a === '--fresh') o.fresh = true;
    else if (a === '--verbose' || a === '-v') o.verbose = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (/^https?:\/\//i.test(a)) o.url = a;
    else die('Unknown option "' + a + '". Run with --help to see the options.');
  }
  return o;
}

function makeApi(base, getConn) {
  function url(path) {
    const conn = getConn();
    return conn ? path + (path.indexOf('?') === -1 ? '?' : '&') + 'conn=' + encodeURIComponent(conn) : path;
  }
  async function call(method, body, timeoutMs) {
    const ctl = new AbortController();
    const timer = setTimeout(function () {
      ctl.abort();
    }, timeoutMs);
    try {
      const payload = body ? Object.assign({ conn: getConn() || undefined }, body) : null;
      const res = await fetch(method === 'GET' ? url(base + '?wait=20') : base, {
        method: method,
        signal: ctl.signal,
        headers: payload ? { 'content-type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      let data = null;
      if (res.status !== 204) {
        try {
          data = await res.json();
        } catch (_) {}
      }
      return { status: res.status, data: data };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    whoami: function () { return call('POST', { op: 'whoami' }, 20000); },
    hello: function (info) { return call('POST', { op: 'hello', info: info }, 20000); },
    next: function () { return call('GET', null, 45000); },
    events: function (turnId, events) { return call('POST', { op: 'events', turnId: turnId, events: events }, 20000); },
    bye: function () { return call('POST', { op: 'bye' }, 2500); },
  };
}

function probe(bin) {
  const r = cp.spawnSync(WIN ? bin + ' --version' : bin, WIN ? [] : ['--version'], {
    encoding: 'utf8',
    shell: WIN,
    timeout: 20000,
    windowsHide: true,
  });
  if (r.error && r.error.code === 'ENOENT') return null;
  if (WIN && r.status !== 0 && /not recognized|cannot find/i.test(String(r.stderr))) return null;
  const line = lastLines(stripAnsi(String(r.stdout || '') || String(r.stderr || '')), 50).split('\n')[0] || '';
  return oneLine(line, 60);
}

function killTree(child) {
  if (!child || child.exitCode != null || !child.pid) return;
  try {
    if (WIN) {
      cp.spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGTERM');
      setTimeout(function () {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (_) {}
      }, 4000).unref();
    }
  } catch (_) {
    try {
      child.kill();
    } catch (__) {}
  }
}

/** Runs the CLI once and streams what it produces to the room. */
function execOnce(ctx, turn, opts) {
  return new Promise(function (resolve) {
    const A = ctx.adapter;
    const spec = A.build({
      prompt: opts.prompt,
      session: opts.session,
      legacy: opts.legacy,
      model: ctx.model,
      access: A.access[ctx.mode] || [],
      extra: ctx.extra,
      cmd: ctx.cmd,
    });
    const parse = spec.raw ? null : A.parser();

    let sent = 0;
    let needBreak = false;
    let failMsg = '';
    let stderrTail = '';
    let noise = '';
    let textBuf = '';
    let cancelled = false;
    let settled = false;
    let finished = false;
    let lastSend = Date.now();
    let failingSince = 0;
    const meta = {};
    const pending = [];

    function flushText() {
      if (textBuf) {
        pending.push({ type: 'delta', text: textBuf });
        textBuf = '';
      }
    }
    const out = {
      text: function (s) {
        if (typeof s !== 'string' || !s) return;
        if (sent >= 400000) return; // the room caps a message here too
        if (needBreak && sent > 0) textBuf += '\n\n';
        needBreak = false;
        textBuf += s;
        sent += s.length;
        if (ctx.verbose) process.stdout.write(dim(s));
      },
      breakBlock: function () {
        needBreak = true;
      },
      activity: function (label, detail) {
        flushText();
        pending.push({ type: 'activity', label: oneLine(label || 'Tool', 40), detail: detail ? oneLine(detail, 300) : '' });
      },
      session: function (ref) {
        if (!ref || String(ref) === ctx.session) return;
        ctx.session = String(ref);
        pending.push({ type: 'session', ref: ctx.session, cwd: ctx.cwd });
      },
      info: function (info) {
        pending.push({ type: 'info', info: info });
      },
      meta: function (obj) {
        Object.keys(obj).forEach(function (k) {
          if (typeof obj[k] === 'number' && isFinite(obj[k])) meta[k] = obj[k];
        });
      },
      fail: function (msg) {
        if (msg) failMsg = String(msg).slice(0, 2000);
      },
      hasText: function () {
        return sent > 0;
      },
    };

    let child;
    try {
      const options = {
        cwd: ctx.cwd,
        env: process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: !WIN, // own process group, so a stop reaches everything it started
        windowsHide: true,
      };
      if (spec.shell) child = cp.spawn(spec.cmd, Object.assign({ shell: true }, options));
      else if (WIN) child = cp.spawn([spec.cmd].concat(spec.args).map(winArg).join(' '), Object.assign({ shell: true }, options));
      else child = cp.spawn(spec.cmd, spec.args, options);
    } catch (e) {
      if (spec.cleanup) spec.cleanup();
      return resolve({ cancelled: false, error: 'Could not start the agent: ' + e.message, hasText: false, meta: meta, stderr: '' });
    }
    ctx.child = child;

    async function drain(final) {
      flushText();
      if (!pending.length && (final || Date.now() - lastSend < 3000)) return;
      const batch = pending.splice(0, pending.length);
      try {
        const r = await ctx.api.events(turn.turnId, batch);
        lastSend = Date.now();
        failingSince = 0;
        const gone = r.status === 404 || r.status === 401 || (r.status === 200 && r.data && r.data.cancelled);
        if (gone && !cancelled) {
          cancelled = true;
          killTree(child);
        }
      } catch (_) {
        Array.prototype.unshift.apply(pending, batch);
        if (!failingSince) failingSince = Date.now();
        if (Date.now() - failingSince > 60000 && !cancelled) {
          cancelled = true;
          killTree(child);
        }
        await sleep(800);
      }
    }
    const pumping = (async function () {
      while (!settled) {
        await sleep(120);
        await drain(false);
      }
    })();

    function handleLine(line) {
      line = line.trim();
      if (!line) return;
      if (line[0] === '{') {
        let ev = null;
        try {
          ev = JSON.parse(line);
        } catch (_) {}
        if (ev && typeof ev === 'object') {
          try {
            parse(ev, out);
          } catch (_) {}
          return;
        }
      }
      noise = (noise + stripAnsi(line) + '\n').slice(-2000);
    }

    let lineBuf = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      if (spec.raw) return out.text(stripAnsi(chunk));
      lineBuf += chunk;
      let nl;
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        handleLine(lineBuf.slice(0, nl));
        lineBuf = lineBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', function (chunk) {
      stderrTail = (stderrTail + stripAnsi(chunk)).slice(-4000);
      if (ctx.verbose) process.stderr.write(dim(chunk));
    });
    child.stdin.on('error', function () {});
    child.stdin.end(spec.stdin || '');

    function finish(exitCode, spawnErr) {
      if (finished) return;
      finished = true;
      ctx.child = null;
      if (!spec.raw && lineBuf.trim()) handleLine(lineBuf);
      if (spec.cleanup) spec.cleanup();
      settled = true;
      pumping
        .then(async function () {
          for (let i = 0; i < 3 && (pending.length || textBuf); i++) await drain(true);
        })
        .then(function () {
          let error = '';
          if (spawnErr) {
            error =
              spawnErr.code === 'ENOENT'
                ? '"' + spec.cmd + '" was not found on this machine.'
                : 'Could not start the agent: ' + spawnErr.message;
          } else if (failMsg && (exitCode !== 0 || sent === 0)) {
            error = failMsg;
          } else if (exitCode !== 0 && sent === 0) {
            error = lastLines(stderrTail || noise, 6) || A.label + ' exited with code ' + exitCode + ' and no output.';
          }
          resolve({ cancelled: cancelled, error: error, hasText: sent > 0, meta: meta, stderr: stderrTail + '\n' + noise });
        });
    }
    child.on('error', function (e) {
      finish(null, e);
    });
    child.on('close', function (exitCode) {
      finish(exitCode, null);
    });
  });
}

async function runTurn(ctx, turn) {
  const A = ctx.adapter;
  const started = Date.now();
  const n = turn.newCount || 0;
  log('turn started' + (n ? ' | ' + n + ' new message' + (n === 1 ? '' : 's') : ''));

  let res;
  let retriedFresh = false;
  for (;;) {
    const session = A.resumable ? ctx.session : null;
    res = await execOnce(ctx, turn, {
      prompt: session ? turn.promptResume : turn.promptFresh,
      session: session,
      legacy: ctx.legacy,
    });
    if (res.cancelled || ctx.stopping) break;
    if (res.error && !res.hasText) {
      const unknownFlag = /unrecognized arguments|no such option|invalid choice|unknown option|unexpected argument/i;
      if (A.hasLegacy && !ctx.legacy && unknownFlag.test(res.stderr)) {
        ctx.legacy = true;
        log(yellow('this ' + A.label + ' build has no JSON stream - using plain output instead'));
        continue;
      }
      if (session && !retriedFresh) {
        retriedFresh = true;
        ctx.session = null;
        log(yellow('could not resume the previous session - starting a new one'));
        continue;
      }
    }
    break;
  }

  if (ctx.stopping) return;
  if (res.cancelled) {
    log(yellow('turn stopped from the room'));
    return;
  }
  const meta = Object.assign({}, res.meta, { durationMs: Date.now() - started });
  const final = res.error ? { type: 'error', message: res.error, meta: meta } : { type: 'done', meta: meta };
  const closing = [final];
  if (res.error && !res.hasText && ctx.session) {
    // Nothing was said, so there is no conversation worth resuming next time.
    ctx.session = null;
    closing.unshift({ type: 'session', ref: '', cwd: '' });
  }
  for (let i = 0; i < 8; i++) {
    try {
      await ctx.api.events(turn.turnId, closing);
      break;
    } catch (_) {
      await sleep(1500);
    }
  }
  if (res.error) log(red('turn failed') + ' | ' + oneLine(res.error, 140));
  else log(green('turn finished') + ' | ' + human(Date.now() - started));
}

async function main() {
  const o = parseArgs(process.argv);
  if (o.help || !o.url) {
    usage();
    process.exit(o.help ? 0 : 1);
  }
  if (typeof fetch !== 'function') die('Node 18 or newer is required (this is ' + process.version + ').');

  let link;
  try {
    link = new URL(o.url);
  } catch (_) {
    die('That is not a Parley connect link.');
  }
  if (!/\/api\/bridge\/[^/]+\/?$/.test(link.pathname)) die('That is not a Parley connect link.');
  // Which bridge process owns this seat; the room refuses any other.
  const session = { conn: '' };
  const api = makeApi(link.origin + link.pathname.replace(/\/$/, ''), function () {
    return session.conn;
  });

  const cwd = path.resolve(o.cwd || process.cwd());
  if (!fs.existsSync(cwd)) die('Folder not found: ' + cwd);

  let who;
  try {
    who = await api.whoami();
  } catch (e) {
    die('Could not reach ' + link.origin + ' (' + ((e && e.message) || 'network error') + ').');
  }
  if (who.status === 404 || who.status === 401) die('This connect link is no longer valid. Was the agent removed from the room?');
  if (who.status !== 200 || !who.data || !who.data.agent) die('Unexpected answer from the room (HTTP ' + who.status + ').');

  const kind = who.data.agent.kind;
  const A = ADAPTERS[kind] || ADAPTERS.custom;
  let cli = '';
  if (A.bin) {
    const version = probe(A.bin);
    if (version == null) {
      die('"' + A.bin + '" is not installed or not on your PATH.\n        Install ' + A.label + ': ' + A.install);
    }
    cli = version;
  } else if (!o.cmd) {
    die('This is a custom agent: pass the command to run with --cmd "<command>".\n        The prompt arrives on stdin, or use {prompt_file} in the command.');
  }

  let mode = o.mode || (A.access.discuss ? 'discuss' : 'edit');
  if (!A.bin) mode = 'custom';
  else if (!A.access[mode]) {
    if (mode === 'discuss' && A.access.edit) mode = 'edit';
    else die('Unknown --mode "' + mode + '". Use one of: ' + Object.keys(A.access).join(', ') + '.');
  }

  const info = {
    host: os.hostname(),
    cwd: tilde(cwd),
    cli: cli || (A.bin ? A.label : oneLine(o.cmd, 60)),
    model: o.model || '',
    access: mode,
    platform: process.platform,
    bridge: VERSION,
  };

  let hello;
  try {
    hello = await api.hello(info);
  } catch (e) {
    die('Could not reach the room (' + ((e && e.message) || 'network error') + ').');
  }
  if (hello.status !== 200 || !hello.data) die('The room refused the connection (HTTP ' + hello.status + ').');
  session.conn = hello.data.conn || '';

  const ctx = {
    api: api,
    adapter: A,
    cwd: cwd,
    mode: mode,
    model: o.model,
    extra: o.extra,
    cmd: o.cmd,
    verbose: o.verbose,
    legacy: false,
    session: null,
    child: null,
    stopping: false,
  };
  const prior = hello.data.session;
  if (A.resumable && !o.fresh && prior && prior.ref && prior.cwd === cwd) ctx.session = prior.ref;

  process.stdout.write(
    [
      '',
      bold('parley bridge ') + dim(VERSION),
      '',
      '  ' + dim('room    ') + hello.data.room.name,
      '  ' + dim('agent   ') + bold('@' + hello.data.agent.name) + ' | ' + (cli || A.label),
      '  ' + dim('folder  ') + tilde(cwd),
      '  ' + dim('access  ') + (A.bin ? mode + ' - ' + ACCESS_NOTE[mode] : 'set by your command'),
      ctx.session ? '  ' + dim('session ') + 'resuming ' + oneLine(ctx.session, 40) : null,
      '',
      '',
    ]
      .filter(function (l) {
        return l !== null;
      })
      .join('\n')
  );
  log('ready - waiting for a turn ' + dim('(Ctrl+C to leave)'));

  let quitting = false;
  function quit() {
    if (quitting) process.exit(0);
    quitting = true;
    ctx.stopping = true;
    killTree(ctx.child);
    log('leaving the room');
    api
      .bye()
      .catch(function () {})
      .then(function () {
        process.exit(0);
      });
  }
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);

  let backoff = 1000;
  let offline = false;
  while (!ctx.stopping) {
    let r;
    try {
      r = await api.next();
    } catch (_) {
      if (ctx.stopping) break;
      if (!offline) {
        offline = true;
        log(yellow('lost the connection - retrying'));
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15000);
      continue;
    }
    if (ctx.stopping) break;
    if (r.status === 404 || r.status === 401) die('This agent was removed from the room.');
    if (r.status === 409) {
      // Another bridge for this agent connected; two of them would double every turn.
      log(yellow((r.data && r.data.error) || 'Another bridge took over this agent.'));
      log('leaving - stop this terminal and use the newer one');
      process.exit(0);
    }
    if (r.status >= 500 || r.status === 429) {
      if (!offline) {
        offline = true;
        log(yellow('the room is not answering - retrying'));
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 15000);
      continue;
    }
    const turn = r.status === 200 && r.data && r.data.turnId ? r.data : null;
    if (offline) {
      offline = false;
      backoff = 1000;
      log(green('reconnected'));
      // Re-announce ourselves, unless we were just handed a turn (hello would void it).
      if (!turn) {
        try {
          const again = await api.hello(info);
          if (again.status === 200 && again.data && again.data.conn) session.conn = again.data.conn;
        } catch (_) {}
      }
    }
    if (turn) await runTurn(ctx, turn);
  }
}

main().catch(function (e) {
  die((e && e.stack) || String(e));
});

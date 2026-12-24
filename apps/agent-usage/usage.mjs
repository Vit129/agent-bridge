import fs from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { cliHome } from './accounts.mjs';

const DAY_MS = 86_400_000;
const modelName = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const count = value => Number.isFinite(value) && value >= 0 ? value : 0;

function modelCall({ id, provider, model, timestamp, tokens, ok }) {
  const at = typeof timestamp === 'number' ? timestamp * (timestamp < 1e12 ? 1000 : 1) : Date.parse(timestamp);
  if (!id || typeof model !== 'string' || !modelName.test(model) || !Number.isFinite(at)) return null;
  return { id: `${provider}:${id}`, provider, model, at, tokens, ok, durationMs: null };
}

export function normalizeClaudeCall(record) {
  const usage = record?.message?.usage;
  if (record?.type !== 'assistant' || !usage) return null;
  return modelCall({
    id: record.requestId || record.message.id,
    provider: 'claude',
    model: record.message.model,
    timestamp: record.timestamp,
    tokens: count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.output_tokens),
    ok: !record.isApiErrorMessage,
  });
}

export function normalizeAgyCall(record, conversation) {
  if (record?.type !== 'PLANNER_RESPONSE' || !Number.isInteger(record.step_index)) return null;
  return modelCall({
    id: `${conversation}:${record.step_index}`,
    provider: 'agy',
    model: record.model,
    timestamp: record.created_at,
    tokens: count(record.input_tokens) + count(record.output_tokens),
    ok: record.status === 'DONE' ? true : ['ERROR', 'FAILED', 'CANCELED', 'CANCELLED'].includes(record.status) ? false : null,
  });
}

export function normalizeCopilotCall(record) {
  if (record?.type !== 'session.usage_record') return null;
  const usage = record.data?.usage;
  if (!usage) return null;
  const call = modelCall({
    id: usage.providerCallId || usage.accounting?.usageId || record.id,
    provider: 'copilot',
    model: usage.model,
    timestamp: record.timestamp,
    tokens: count(usage.inputTokens) + count(usage.outputTokens),
    ok: usage.finishReason ? !['error', 'canceled', 'cancelled'].includes(usage.finishReason) : null,
  });
  if (call && Number.isFinite(usage.duration) && usage.duration >= 0) call.durationMs = usage.duration;
  return call;
}

export function aggregateCalls(calls, days, now = Date.now()) {
  const since = now - days * DAY_MS;
  const unique = new Map();
  for (const call of calls) {
    if (!call || call.at < since || call.at > now) continue;
    const prior = unique.get(call.id);
    if (!prior || call.tokens >= prior.tokens) unique.set(call.id, call);
  }
  const models = new Map();
  for (const call of unique.values()) {
    const key = JSON.stringify([call.provider, call.accountId, call.model]);
    const totals = models.get(key) ?? { provider: call.provider, accountId: call.accountId, label: call.label, model: call.model, calls: 0, finished: 0, success: 0, tokens: 0, times: 0, durationMs: 0 };
    totals.calls++;
    totals.tokens += call.tokens;
    if (typeof call.ok === 'boolean') totals.finished++;
    if (call.ok) totals.success++;
    if (Number.isFinite(call.durationMs)) {
      totals.times++;
      totals.durationMs += call.durationMs;
    }
    models.set(key, totals);
  }
  return [...models.values()].map(({ provider, accountId, label, model, calls, finished, success, tokens, times, durationMs }) => ({
    provider, ...(accountId ? { accountId, label } : {}), model, calls, tokens,
    okPct: finished ? Math.round(100 * success / finished) : null, avgMs: times ? durationMs / times : null,
  })).sort((first, second) => second.tokens - first.tokens);
}

const sessionFolders = { claude: 'projects', agy: 'brain', copilot: 'session-state', codex: 'sessions' };
const sessionRoot = (provider, home) => path.join(home, sessionFolders[provider]);
// The Antigravity desktop app writes the same transcripts to a sibling of the CLI home.
// shortcut: only the default `antigravity-cli` home gets its sibling; a manual home is read as given, when a custom app layout appears.
const agyHomes = home => path.basename(home) === 'antigravity-cli' ? [home, path.join(path.dirname(home), 'antigravity')] : [home];
const agyTranscript = (root, conversation) => path.join(root, conversation, '.system_generated', 'logs', 'transcript.jsonl');
const copilotTranscript = (root, session) => path.join(root, session, 'events.jsonl');
const codexTranscript = name => /^rollout-.*\.jsonl$/.test(name);

async function matchingFiles(root, matches, recursive = false) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const files = entries.filter(entry => entry.isFile() && matches(entry.name)).map(entry => path.join(root, entry.name));
  if (!recursive) return files;
  const nested = await Promise.all(entries.filter(entry => entry.isDirectory()).map(entry =>
    matchingFiles(path.join(root, entry.name), matches, true)));
  return files.concat(...nested);
}

function claudeContextTokens(record) {
  const usage = record?.message?.usage;
  if (record?.type !== 'assistant' || !usage) return null;
  const hasTokenField = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .some(key => Number.isFinite(usage[key]) && usage[key] >= 0);
  if (!hasTokenField) return null;
  return count(usage.input_tokens) + count(usage.cache_creation_input_tokens) + count(usage.cache_read_input_tokens);
}

function codexContextTokens(record) {
  if (record?.type !== 'event_msg' || record?.payload?.type !== 'token_count') return null;
  const inputTokens = record.payload.info?.last_token_usage?.input_tokens;
  return Number.isFinite(inputTokens) && inputTokens >= 0 ? inputTokens : null;
}

export function extractLatestContextTokens(linesOrRecords) {
  if (!Array.isArray(linesOrRecords)) return null;
  let latest = null;
  for (const item of linesOrRecords) {
    let record = item;
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      try { record = JSON.parse(trimmed); } catch { continue; }
    }
    if (!record || typeof record !== 'object') continue;
    const tokens = claudeContextTokens(record) ?? codexContextTokens(record);
    if (tokens !== null) latest = tokens;
  }
  return latest;
}

async function listActivityFiles(provider, home) {
  const root = sessionRoot(provider, home);
  if (provider === 'claude' || provider === 'codex') {
    return matchingFiles(root, provider === 'claude' ? name => name.endsWith('.jsonl') : codexTranscript, true);
  }
  if (provider === 'agy') {
    return (await Promise.all(agyHomes(home).map(async agyHome => {
      const brain = sessionRoot('agy', agyHome);
      const folders = await directories(brain).catch(() => []);
      return [...folders.map(folder => agyTranscript(brain, folder)),
        ...await matchingFiles(path.join(agyHome, 'conversations'), name => name.endsWith('.pb'))];
    }))).flat();
  }
  const folders = await directories(root).catch(() => []);
  return folders.map(folder => copilotTranscript(root, folder));
}

export async function recentProviderActivity(provider, home, now) {
  const files = await listActivityFiles(provider, home);
  let latest = 0;
  await Promise.all(files.map(async file => {
    const info = await lstat(file).catch(() => undefined);
    if (info?.isFile() && info.mtimeMs <= now) latest = Math.max(latest, Math.floor(info.mtimeMs));
  }));
  return latest && now - latest <= 120_000 ? latest : undefined;
}

export async function recentProviderContextTokens(provider, home, now) {
  if (provider !== 'claude' && provider !== 'codex') return undefined;
  const files = await listActivityFiles(provider, home);
  let latestMtime = 0;
  let latestFile;
  await Promise.all(files.map(async file => {
    const info = await lstat(file).catch(() => undefined);
    if (info?.isFile() && info.mtimeMs <= now && info.mtimeMs > latestMtime) {
      latestMtime = info.mtimeMs;
      latestFile = file;
    }
  }));
  if (!latestFile || now - latestMtime > 120_000) return undefined;
  const lines = [];
  try {
    const rl = readline.createInterface({ input: fs.createReadStream(latestFile), crlfDelay: Infinity });
    for await (const line of rl) lines.push(line);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  const tokens = extractLatestContextTokens(lines);
  return tokens === null ? undefined : tokens;
}

async function directories(root) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function readRecentLines(file, since, accept) {
  try {
    if ((await stat(file)).mtimeMs < since) return;
    const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let data;
      try { data = JSON.parse(line); } catch { continue; }
      accept(data);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const MAX_CACHED_FILES = 2000;
const fileCallCache = new Map();

async function readCachedFileCalls(cacheKey, file, since, parseFile) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (info.mtimeMs < since) return [];
  const cached = fileCallCache.get(cacheKey);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return cached.calls;
  }
  const calls = await parseFile();
  if (fileCallCache.size >= MAX_CACHED_FILES) {
    fileCallCache.delete(fileCallCache.keys().next().value);
  }
  fileCallCache.set(cacheKey, { mtimeMs: info.mtimeMs, size: info.size, calls });
  return calls;
}

async function readCodexCalls(root, since, add) {
  let entries;
  try {
    entries = await readdir(root, { recursive: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries.filter(name => codexTranscript(path.basename(name)))) {
    const file = path.join(root, entry);
    const fileCalls = await readCachedFileCalls(`codex:${file}`, file, since, async () => {
      const parsed = [];
      let turn;
      let previousTotal;
      await readRecentLines(file, since, record => {
        const payload = record?.payload;
        if (record?.type === 'turn_context' && payload?.turn_id) {
          if (turn?.id !== payload.turn_id) turn = { id: payload.turn_id, model: payload.model, tokens: 0 };
        } else if (record?.type === 'event_msg' && payload?.type === 'token_count') {
          const total = payload.info?.total_token_usage?.total_tokens;
          if (!Number.isFinite(total)) return;
          const tokens = total >= previousTotal ? total - previousTotal : count(payload.info?.last_token_usage?.total_tokens);
          previousTotal = total;
          if (turn) turn.tokens += tokens;
        } else if (record?.type === 'event_msg' && ['task_complete', 'turn_aborted'].includes(payload?.type) &&
          turn?.id === payload.turn_id && turn.tokens > 0) {
          const call = modelCall({
            ...turn, provider: 'codex', timestamp: record.timestamp,
            ok: payload.type === 'task_complete',
          });
          if (call && Number.isFinite(payload.duration_ms) && payload.duration_ms >= 0) call.durationMs = payload.duration_ms;
          if (call) parsed.push(call);
          turn = undefined;
        }
      });
      return parsed;
    });
    for (const call of fileCalls) add(call);
  }
}

export async function readModelCalls({ env = process.env, now = Date.now(), providers = ['claude', 'agy', 'copilot', 'codex'] } = {}) {
  const since = now - 30 * DAY_MS;
  const roots = Object.fromEntries(providers.map(provider => [provider, sessionRoot(provider, cliHome(provider, env))]));
  const calls = [];
  const add = call => { if (call && call.at >= since) calls.push(call); };
  await Promise.all([
    (async () => {
      if (!providers.includes('claude')) return;
      for (const folder of await directories(roots.claude)) {
        const project = path.join(roots.claude, folder);
        let entries;
        try { entries = await readdir(project, { withFileTypes: true }); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
          const file = path.join(project, entry.name);
          const fileCalls = await readCachedFileCalls(`claude:${file}`, file, since, async () => {
            const parsed = [];
            await readRecentLines(file, since, line => {
              const call = normalizeClaudeCall(line);
              if (call) parsed.push(call);
            });
            return parsed;
          });
          for (const call of fileCalls) add(call);
        }
      }
    })(),
    (async () => {
      if (!providers.includes('agy')) return;
      for (const agyHome of agyHomes(cliHome('agy', env))) {
        const brain = sessionRoot('agy', agyHome);
        for (const conversation of await directories(brain)) {
          const file = agyTranscript(brain, conversation);
          const fileCalls = await readCachedFileCalls(`agy:${file}`, file, since, async () => {
            const parsed = [];
            await readRecentLines(file, since, line => {
              const call = normalizeAgyCall(line, conversation);
              if (call) parsed.push(call);
            });
            return parsed;
          });
          for (const call of fileCalls) add(call);
        }
      }
    })(),
    (async () => {
      if (!providers.includes('copilot')) return;
      for (const session of await directories(roots.copilot)) {
        const events = copilotTranscript(roots.copilot, session);
        const fileCalls = await readCachedFileCalls(`copilot:${events}`, events, since, async () => {
          const parsed = [];
          await readRecentLines(events, since, line => {
            const call = normalizeCopilotCall(line);
            if (call) parsed.push(call);
          });
          return parsed;
        });
        for (const call of fileCalls) add(call);
      }
    })(),
    providers.includes('codex') ? readCodexCalls(roots.codex, since, add) : undefined,
  ]);
  return calls;
}

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { defaultSettings, validSettings } from '../apps/agent-usage/quota.mjs';
import { format } from '../apps/agent-usage/ui/strings.mjs';
import { extractLatestContextTokens, recentProviderContextTokens } from '../apps/agent-usage/usage.mjs';
import { contextPressureModel, quotaViewModel } from '../apps/agent-usage/view-model.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

test('[TC-CTX-01][BE-UT] extractLatestContextTokens returns latest Claude turn context size, not cumulative total', () => {
  const records = [
    {
      type: 'assistant',
      message: { usage: { input_tokens: 1000, cache_creation_input_tokens: 5000, cache_read_input_tokens: 20000, output_tokens: 900 } },
    },
    { type: 'user', message: { content: 'next turn' } },
    {
      type: 'assistant',
      message: { usage: { input_tokens: 2000, cache_creation_input_tokens: 3000, cache_read_input_tokens: 40000, output_tokens: 1500 } },
    },
  ];
  assert.equal(extractLatestContextTokens(records), 45_000);
});

test('[TC-CTX-02][BE-UT] extractLatestContextTokens extracts Codex last_token_usage.input_tokens from latest token_count event', () => {
  const records = [
    {
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 120_000, output_tokens: 500 },
          total_token_usage: { input_tokens: 500_000, total_tokens: 520_000 },
        },
      },
    },
    {
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: { input_tokens: 185_000, output_tokens: 800 },
          total_token_usage: { input_tokens: 685_000, total_tokens: 705_000 },
        },
      },
    },
  ];
  assert.equal(extractLatestContextTokens(records), 185_000);
});

test('[TC-CTX-03][BE-UT] extractLatestContextTokens handles JSONL strings, malformed lines, and empty input', () => {
  assert.equal(extractLatestContextTokens([]), null);
  assert.equal(extractLatestContextTokens(null), null);
  assert.equal(extractLatestContextTokens(['', 'not-json', '{"type":"user"}']), null);
  const lines = [
    'not-json',
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 500, cache_read_input_tokens: 1500 } } }),
    '',
    JSON.stringify({ type: 'assistant', message: { usage: { output_tokens: 42 } } }),
  ];
  assert.equal(extractLatestContextTokens(lines), 2000);
});

test('[TC-CTX-04][BE-UT] recentProviderContextTokens reads newest active transcript only', async () => {
  const root = makeTempDir('agent-usage-ctx-');
  try {
    const now = Date.parse('2026-12-24T12:00:00Z');
    const projectDir = path.join(root, 'projects', 'demo');
    mkdirSync(projectDir, { recursive: true });
    const older = path.join(projectDir, 'older.jsonl');
    const newer = path.join(projectDir, 'newer.jsonl');
    writeFileSync(older, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 100_000 } } }) + '\n');
    writeFileSync(newer, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 420_000, cache_read_input_tokens: 30_000 } } }) + '\n');
    utimesSync(older, new Date(now - 60_000), new Date(now - 60_000));
    utimesSync(newer, new Date(now - 10_000), new Date(now - 10_000));

    assert.equal(await recentProviderContextTokens('claude', root, now), 450_000);
    assert.equal(await recentProviderContextTokens('claude', root, now + 180_000), undefined);
    assert.equal(await recentProviderContextTokens('agy', root, now), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('[TC-CTX-05][BE-UT] validSettings accepts optional compactWarnTokens and rejects invalid values', () => {
  assert.equal(defaultSettings.compactWarnTokens, 400_000);
  assert.equal(validSettings({ ...defaultSettings, compactWarnTokens: 0 }), true);
  assert.equal(validSettings({ ...defaultSettings, compactWarnTokens: 250_000 }), true);
  const withoutField = { ...defaultSettings };
  delete withoutField.compactWarnTokens;
  assert.equal(validSettings(withoutField), true);
  assert.equal(validSettings({ ...defaultSettings, compactWarnTokens: -1 }), false);
  assert.equal(validSettings({ ...defaultSettings, compactWarnTokens: 1.5 }), false);
  assert.equal(validSettings({ ...defaultSettings, compactWarnTokens: '400000' }), false);
});

test('[TC-CTX-06][FE-BL] contextPressureModel classifies ok/warn, honors disabled threshold 0, and formats with strings.mjs', () => {
  assert.equal(contextPressureModel(null), null);
  assert.equal(contextPressureModel(-5), null);
  assert.deepEqual(contextPressureModel(120_000, 400_000), {
    level: 'ok',
    tokens: 120_000,
    threshold: 400_000,
    label: format.contextPressureOk('120k'),
  });
  assert.deepEqual(contextPressureModel(400_000, 400_000), {
    level: 'warn',
    tokens: 400_000,
    threshold: 400_000,
    label: format.contextPressureWarn('400k'),
  });
  assert.deepEqual(contextPressureModel(1_200_000, 0), {
    level: 'ok',
    tokens: 1_200_000,
    threshold: 0,
    label: format.contextPressureOk('1.2M'),
  });
});

test('[TC-CTX-07][FE-BL] quotaViewModel attaches contextPressure from active entries and honors settings.compactWarnTokens', () => {
  const data = {
    quota: [
      { provider: 'claude', label: 'Claude Code', windows: [], capacity: null },
      { provider: 'agy', label: 'Antigravity · Gemini', windows: [], capacity: null },
    ],
    active: [{ provider: 'claude', lastActivity: 1_000, activeContextTokens: 320_000 }],
    routes: {
      claudeToAgy: { requested: 'agy', target: 'agy', reason: 'ok' },
      agyToClaude: { requested: 'claude', target: 'claude', reason: 'ok' },
    },
    settings: { ...defaultSettings, compactWarnTokens: 300_000 },
  };
  const vm = quotaViewModel(data, { now: 2_000, timeZone: 'UTC' });
  assert.equal(vm.rows[0].contextPressure?.level, 'warn');
  assert.equal(vm.rows[0].contextPressure?.label, format.contextPressureWarn('320k'));
  assert.equal(vm.rows[1].contextPressure, null);
});

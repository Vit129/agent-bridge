import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as strings from '../apps/agent-usage/ui/strings.mjs';
import { routeThresholdProblem as browserRouteThresholdProblem } from '../apps/agent-usage/ui/route-thresholds.mjs';
import { routeThresholdProblem as pluginRouteThresholdProblem } from '../plugins/agy/scripts/lib/quota-route.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(path.join(root, file), 'utf8');
const ui = 'apps/agent-usage/ui';
const listTests = () => [
  ...readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => `tests/${name}`),
  ...readdirSync(path.join(root, 'tests/tests-web')).filter(name => name.endsWith('.spec.mjs')).map(name => `tests/tests-web/${name}`),
];
const lines = text => text.split('\n').map((line, index) => ({ line, number: index + 1 }));
const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '');
// Remove the :root / theme blocks (the token definitions) so everything left is a consumer of tokens.
const withoutTokenBlocks = css => css.replace(/:root[^{]*\{[^}]*\}/g, match => match.replace(/[^\n]/g, ' '));
const offenders = (file, text, pattern) => lines(text).filter(({ line }) => pattern.test(line)).map(({ line, number }) => `${file}:${number}: ${line.trim()}`);

// Check each hex VALUE with its position, never a whole line: a var() or an allowed token on the same line must not hide it.
const hexValue = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![-\w])/g;
// A '#' that is an anchor, not a colour (checked on the text right before the match, not on the line).
const anchorBefore = /(?:href="|\{ ')$/;
const tokenBlocks = css => [...css.matchAll(/:root[^{]*\{[^}]*\}/g)].map(match => [match.index, match.index + match[0].length]);
const findHexOffenders = (file, text, allowedRanges = []) => [...text.matchAll(hexValue)]
  .filter(({ index }) => !allowedRanges.some(([start, end]) => index >= start && index < end))
  .filter(({ index }) => !anchorBefore.test(text.slice(Math.max(0, index - 6), index)))
  .map(({ 0: value, index }) => {
    const number = text.slice(0, index).split('\n').length;
    return `${file}:${number}: ${value} in ${lines(text)[number - 1].line.trim()}`;
  });

test('[TC-AGU-88][BE-UT][Security] no hex colour outside the :root token blocks of styles.css', () => {
  const css = stripComments(read(`${ui}/styles.css`));
  const found = [
    ...findHexOffenders('styles.css', css, tokenBlocks(css)),
    ...['dashboard.mjs', 'strings.mjs', 'index.html'].flatMap(file => findHexOffenders(file, stripComments(read(`${ui}/${file}`)))),
  ];
  assert.deepEqual(found, [], 'Define colours as a token in :root and use var(--token).');
  assert.equal(findHexOffenders('sample.mjs', "const c = '#deadbeef';").length, 1);
});

test('[TC-AGU-97][BE-UT][Security] a hex value on a line that also has a var() or anchor is still reported; token blocks stay allowed', () => {
  const css = ':root { --a: #fff; }\n.x { color: var(--a); border-color: #123456; }\n.y { background: #abc; }';
  const found = findHexOffenders('t.css', css, tokenBlocks(css));
  assert.deepEqual(found.map(entry => entry.split(' in ')[0]), ['t.css:2: #123456', 't.css:3: #abc']);
  assert.equal(findHexOffenders('t.html', '<a href="#abc" data-x="#ff0000">').length, 1);
  assert.equal(findHexOffenders('t.mjs', "const a = { '#aa': var(--x), c: '#ff00aa80' };").length, 1);
});

test('[TC-AGU-89][BE-UT] every font-size outside :root is a --text-* token', () => {
  const found = offenders('styles.css', withoutTokenBlocks(stripComments(read(`${ui}/styles.css`))), /font-size\s*:(?!\s*var\(--text-)/);
  assert.deepEqual(found, [], 'Add a step to the type scale in :root (--text-*) and use var(--text-*).');
});

test('[TC-AGU-90][BE-UT] dashboard.mjs holds no quota rule or fixed time zone', () => {
  const code = stripComments(read(`${ui}/dashboard.mjs`));
  const found = offenders('dashboard.mjs', code, /autoRoute\s*===|capacity\s*>=|severity\[|\.level\s*===|Asia\/Bangkok|\bICT\b/);
  assert.deepEqual(found, [], 'Move the rule into view-model.mjs; the dashboard only renders its result.');
});

test('[TC-AGU-91][BE-UT] no Asia/Bangkok or ICT literal in shipped Agent Usage code', () => {
  const files = ['server.mjs', 'view-model.mjs', 'quota.mjs', `ui/dashboard.mjs`, 'ui/strings.mjs'].map(file => `apps/agent-usage/${file}`);
  const found = files.flatMap(file => offenders(file, stripComments(read(file)), /Asia\/Bangkok|\bICT\b/));
  assert.deepEqual(found, [], 'Use the viewer time zone from the view-model, never a fixed one.');
});

test('[TC-AGU-111][BE-UT] every data-label in the dashboard HTML has a translator key, and no Thai literal sits outside strings.mjs', () => {
  const html = read(`${ui}/index.html`);
  const missing = [...html.matchAll(/data-label(?:-aria|-placeholder)?="([\w.]+)"/g)].map(([, key]) => key).filter(key => !(key in strings.text.domLabels));
  assert.deepEqual(missing, [], 'Add the key to text.domLabels in ui/strings.mjs.');
  const thai = /[\u0E01-\u0E3F\u0E40-\u0E7F]/;
  const literals = [`${ui}/index.html`, `${ui}/dashboard.mjs`, 'apps/agent-usage/view-model.mjs']
    .flatMap(file => lines(read(file)).filter(({ line }) => thai.test(line)).map(({ number }) => `${file}:${number}`));
  assert.deepEqual(literals, [], 'Move Thai text into ui/strings.mjs and reference it.');
});

test('[TC-AGU-112][BE-UT] the dashboard HTML and JS carry no English text outside strings.mjs', () => {
  const visible = read(`${ui}/index.html`)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(code|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .split('\n')
    .map((line, index) => ({ text: line.replace(/<[^>]*>/g, ' '), number: index + 1 }));
  const english = visible.filter(({ text }) => /[A-Za-z]/.test(text)).map(({ text, number }) => `index.html:${number}: ${text.trim()}`);
  assert.deepEqual(english, [], 'Move the text into text.domLabels in ui/strings.mjs and reference it with data-label.');
  const literals = offenders('dashboard.mjs', stripComments(read(`${ui}/dashboard.mjs`)), /textContent\s*=\s*['"`](?!['"`])/);
  assert.deepEqual(literals, [], 'Add the text to ui/strings.mjs and reference it.');
});

test('[TC-AGU-113][BE-UT] the browser threshold check is byte-identical to the shipped plugin core', () => {
  assert.equal(browserRouteThresholdProblem.toString(), pluginRouteThresholdProblem.toString(),
    'Keep apps/agent-usage/ui/route-thresholds.mjs and plugins/agy/scripts/lib/quota-route.mjs in sync.');
});

test('[TC-AGU-92][BE-UT] dashboard text comes from strings.mjs and every referenced key exists', () => {
  const missing = [];
  for (const file of [`${ui}/dashboard.mjs`, 'apps/agent-usage/view-model.mjs']) {
    const code = stripComments(read(file));
    for (const [, group, key] of code.matchAll(/\b(text|format|levelLabels|stateLabels|windowNames|routeNames|creditStatusLabels|accountKindLabels)\.(\w+)/g)) {
      if (!(key in strings[group])) missing.push(`${file}: ${group}.${key}`);
    }
  }
  assert.deepEqual(missing, []);
  const literals = offenders('dashboard.mjs', stripComments(read(`${ui}/dashboard.mjs`)), /textContent\s*=\s*['"`](?!['"`])/);
  assert.deepEqual(literals, [], 'Add the text to ui/strings.mjs and reference it.');
});

test('[TC-AGU-93][BE-UT] every test title carries an id and a [BE|FE-BL|UT|IT] tag, and ids are unique', () => {
  const untagged = [];
  const seen = new Map();
  for (const file of listTests()) {
    for (const { line, number } of lines(read(file))) {
      const title = /\btest(?:\.(?!describe)\w+)?\(\s*(["'`])(.+?)\1\s*,/.exec(line)?.[2];
      if (title === undefined) continue;
      const match = /^\[((?:TC|TS)-[A-Z0-9-]+|(?:TC|TS)-[A-Z]+-\$\{\w+\})\]\s?\[(?:BE|FE)-(?:BL|UT|IT)\]/.exec(title);
      if (!match) { untagged.push(`${file}:${number}: ${title}`); continue; }
      const id = match[1];
      if (id.includes('${')) continue; // generated ids are listed explicitly in the spec loop
      if (seen.has(id)) untagged.push(`${file}:${number}: duplicate id ${id} (also ${seen.get(id)})`);
      seen.set(id, `${file}:${number}`);
    }
  }
  assert.deepEqual(untagged, [], 'Title format: [TC-<AREA>-NN][BE|FE-BL|UT|IT] ...');
});

test('[TC-AGU-94][BE-UT][Security] no test spawns launchctl and only one runner touches it in product code', () => {
  const found = listTests().flatMap(file => offenders(file, stripComments(read(file)), /(?:spawn|exec)\w*\([^)]*launchctl|\/bin\/launchctl/)
    .filter(() => !file.endsWith('architecture-guard.test.mjs')));
  assert.deepEqual(found, [], 'Inject a fake launchctl runner into launch-agents.mjs; never call the real one from a test.');
  const code = stripComments(read('apps/agent-usage/launch-agents.mjs'));
  assert.equal(code.match(/(?:spawnSync|execFileSync|execFile|spawn)\(\s*launchctl\b/g)?.length, 1, 'launchctl must be spawned in realLaunchctl only.');
});

test('[TC-AGU-119][BE-UT] every skill or agent that delegates tells the source to size the job with route --sessions first', () => {
  const delegating = [
    'plugins/agy/cc/skills/agy-cli-runtime/SKILL.md',
    'plugins/agy/codex/skills/agy-cli-runtime/SKILL.md',
    'plugins/agy/agents/agy-rescue.md',
    'plugins/cc-for-agy/skills/ask/SKILL.md',
    'plugins/cc-for-agy/skills/handoff/SKILL.md',
  ];
  const missing = delegating.filter(file => !read(file).includes('route --sessions'));
  assert.deepEqual(missing, [], 'Add the sizing step: estimate --sessions and run route --sessions before delegating.');
});

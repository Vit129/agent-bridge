import { estimateCapacity, levelFor, readQuota } from './quota.mjs';
import { probeNativeQuota } from './provider-quota.mjs';
import { accountEnvironment, accountsForProvider } from './accounts.mjs';
import { creditStage } from './reset-credits.mjs';

// A CLI probe takes 5–17 s. A read waits this long for one, then answers from the last sample
// while the probe finishes in the background, so the quota API never blocks on a slow CLI.
const probeWaitMs = 2500;

export function createLiveQuotaReader({ env = process.env, now = Date.now, probe = probeNativeQuota,
  log = message => process.stderr.write(`${message}\n`), publish = () => {}, waitMs = probeWaitMs } = {}) {
  const cache = new Map();

  function startProbe(key, row, account, previous) {
    const attemptedAt = now();
    const entry = { ...previous, attemptedAt };
    entry.pending = (async () => {
      let next;
      let error = null;
      try {
        next = await probe(row.provider, accountEnvironment(row.provider, account, env), now);
      } catch (failure) {
        error = failure.killed ? 'timeout' : typeof failure.code === 'number' ? `exit ${failure.code}` : failure.code || failure.name;
        if (error !== previous?.error) log(`Agent Usage · ${row.provider} quota probe: ${error}`);
      }
      if (next) {
        try {
          if (!account) publish(row.provider, next, env);
        } catch (failure) {
          log(`Agent Usage · ${row.provider} quota cache: ${failure.code ?? failure.name}`);
        }
      }
      // A failed probe keeps the last good credit data (and when it was captured) so reminders and the list survive.
      const result = {
        sample: next ?? previous?.sample, attemptedAt, error,
        creditsObservedAt: next ? (next.rateLimitResetCredits ? next.captured : undefined) : previous?.creditsObservedAt,
      };
      if (cache.get(key) === entry) cache.set(key, result);
    })();
    cache.set(key, entry);
    return entry;
  }

  async function settled(entry) {
    if (!entry?.pending) return;
    let timer;
    await Promise.race([entry.pending, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
  }

  return async function readLiveQuota(settings) {
    const rows = readQuota(settings, { env, nowSec: Math.floor(now() / 1000), includeRouteFallback: true });
    const profiles = rows.map(row => {
      const configured = accountsForProvider(settings, row.provider);
      const account = configured.find(profile => profile?.id === row.accountId);
      return { row, account, key: JSON.stringify([row.provider, row.accountId, account?.home]),
        display: Boolean(account || configured.includes(null)) };
    });
    const keys = new Set(profiles.map(profile => profile.key));
    for (const key of cache.keys()) {
      if (!keys.has(key)) cache.delete(key);
    }
    const cadence = settings.refreshMinutes * 60_000;
    const freshFor = Math.max(5 * 60_000, cadence + 60_000);
    const results = await Promise.all(profiles.map(async ({ row, account, key }) => {
      const previous = cache.get(key);
      if (row.windows.every(window => window.state === 'live' && window.remaining !== null)) {
        if (previous?.error) previous.error = null;
        return row;
      }
      const newReminderWindow = previous?.sample?.rateLimitResetCredits?.credits?.some(credit => {
        const stage = creditStage(credit, now());
        return stage && previous.attemptedAt < stage.startsAt;
      });
      // One probe per account at a time: a read during a running probe waits on it instead of starting another.
      const due = !previous || now() - previous.attemptedAt >= cadence || newReminderWindow;
      await settled(previous?.pending ? previous : due ? startProbe(key, row, account, previous) : null);
      const current = cache.get(key) ?? {};
      const sample = current.sample;
      const errorReason = current.error;
      const creditsObservedAt = current.creditsObservedAt;
      if (row.provider === 'claude' && errorReason) row = { ...row, state: 'error', error: errorReason };
      if (!sample) return row;
      const time = now();
      const state = time - sample.captured <= freshFor ? 'live' : 'aging';
      let usedNative = false;
      const windows = row.windows.map(window => {
        const replacement = sample.windows[window.short];
        if (!replacement || (replacement.resetsAt !== null && replacement.resetsAt * 1000 <= time)) return window;
        if (window.state === 'live' && (state !== 'live' || row.capturedAt * 1000 > sample.captured)) return window;
        if (state === 'aging' && window.remaining !== null && row.capturedAt * 1000 > sample.captured) return window;
        usedNative = true;
        return { ...window, ...replacement, state, level: levelFor(replacement.remaining, settings), source: `${row.provider}-cli` };
      });
      if (Number.isFinite(creditsObservedAt)) row = {
        ...row, rateLimitResetCredits: sample.rateLimitResetCredits, creditsObservedAt,
        capturedAt: Math.floor(sample.captured / 1000),
      };
      if (!usedNative) return row;
      return { ...row, windows, capturedAt: Math.max(row.capturedAt ?? 0, Math.floor(sample.captured / 1000)), capacity: estimateCapacity(windows, settings) };
    }));
    return results.filter((_, index) => profiles[index].display);
  };
}

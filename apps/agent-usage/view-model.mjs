// Pure view-model for the dashboard: every quota rule (alerts, levels, route status, target, schedule) lives here.
// No DOM; the dashboard only renders what this returns. Text comes from ui/strings.mjs.
import { availableResetCredits, creditExpiryLabel } from './reset-credits.mjs';
import { format, levelLabels, routeNames, stateLabels, text } from './ui/strings.mjs';

const severity = { watch: 1, low: 2, critical: 3 };
const locale = 'en-GB';
export const PROC_STATS_INTERVAL_MS = 60_000;
export const DEFAULT_COMPACT_WARN_TOKENS = 400_000;

function formatContextTokens(tokens) {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(Math.round(tokens));
}

export function contextPressureModel(contextTokens, warnThreshold = DEFAULT_COMPACT_WARN_TOKENS) {
  if (!Number.isFinite(contextTokens) || contextTokens < 0) return null;
  const threshold = Number.isFinite(warnThreshold) && warnThreshold >= 0 ? warnThreshold : DEFAULT_COMPACT_WARN_TOKENS;
  const tokens = Math.round(contextTokens);
  const formatted = formatContextTokens(tokens);
  const level = threshold > 0 && tokens >= threshold ? 'warn' : 'ok';
  return {
    level,
    tokens,
    threshold,
    label: level === 'warn' ? format.contextPressureWarn(formatted) : format.contextPressureOk(formatted),
  };
}

function formatCpu(value) {
  return String(Math.round((Number(value) || 0) * 10) / 10);
}

function formatRam(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes < kb) return `${Math.round(bytes)} B`;
  if (bytes < mb) return `${Math.round(bytes / kb)} KB`;
  if (bytes < gb) return `${Math.round(bytes / mb)} MB`;
  return `${(bytes / gb).toFixed(1)} GB`;
}

export function procStatsLine(stats, { error } = {}) {
  if (error) return { state: 'error', text: text.procUnavailable, title: '', detail: '' };
  if (!stats?.running) return { state: 'off', text: text.procNotRunning, title: '', detail: '' };
  const summary = format.procSummary(formatCpu(stats.cpuPercent), formatRam(stats.rssBytes), stats.processCount);
  const title = stats.top ? format.procTop(stats.top.name, formatCpu(stats.top.cpuPercent)) : '';
  const detail = stats.parts
    ? ['cli', 'vscode', 'deepseek'].map(key => {
        const part = stats.parts[key];
        const label = text.procPartLabels[key];
        return part?.running ? format.procPartRunning(label, formatCpu(part.cpuPercent)) : format.procPartOff(label);
      }).join(' · ')
    : '';
  return { state: 'running', text: summary, title, detail };
}

export function routeStatus(decision, autoRoute) {
  if (autoRoute === false) return 'Off';
  return decision.target === decision.requested ? 'Allowed' : 'Diverted';
}

export function displayQuotaPercent(remaining) {
  return Math.floor(remaining);
}

function formatters(timeZone) {
  const options = { dateStyle: 'medium', timeStyle: 'short' };
  return {
    clock: new Intl.DateTimeFormat(locale, options),
    hhmm: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone }),
    zoned: new Intl.DateTimeFormat(locale, { ...options, timeZone }),
    zoneName: new Intl.DateTimeFormat(locale, { timeZone, timeStyle: 'long' }),
  };
}

export function localTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function zoneLabel(formatter, when) {
  return formatter.formatToParts(when).find(part => part.type === 'timeZoneName')?.value ?? '';
}

function windowModel(window, row, zones, now) {
  const live = window.state === 'live';
  const level = live ? window.level : 'unknown';
  const label = live ? levelLabels[level] : stateLabels[window.state] || stateLabels.unknown;
  const hasReset = Number.isFinite(window.resetsAt) && window.resetsAt > 0;
  const prefix = window.state === 'reset_assumed' ? text.lastReportedReset : text.resets;
  const resetAtMs = hasReset ? window.resetsAt * 1000 : null;
  const timeText = hasReset ? zones.hhmm.format(resetAtMs) : null;
  const resetStatus = !hasReset
    ? text.resetUnavailable
    : window.remaining === 100 && resetAtMs <= now
      ? `Reset to 100% at ${timeText}`
      : `Resets ${timeText}`;
  return {
    short: window.short, level, label,
    amount: window.remaining === null ? '—' : `${displayQuotaPercent(window.remaining)}%`,
    meter: window.remaining === null ? null : {
      percent: window.remaining, value: displayQuotaPercent(window.remaining), label: format.meterLabel(row.label, window.short),
    },
    mobileName: window.short === 'monthly' ? text.monthly : window.short,
    resetText: hasReset ? format.resetAt(prefix, zones.clock.format(resetAtMs)) : text.resetUnavailable,
    resetStatus,
  };
}

function rowModel(row, settings, active, zones, now) {
  const alerts = [];
  const windows = row.windows.map(window => {
    if (window.state === 'live' && severity[window.level]) alerts.push({ ...window, provider: row.label });
    return windowModel(window, row, zones, now);
  });
  const captured = Number.isFinite(row.capturedAt) ? format.updated(zones.clock.format(row.capturedAt * 1000)) : text.waitingForSnapshot;
  const activeEntry = active.get(row.provider);
  const contextPressure = activeEntry?.activeContextTokens !== undefined
    ? contextPressureModel(activeEntry.activeContextTokens, settings.compactWarnTokens ?? DEFAULT_COMPACT_WARN_TOKENS)
    : null;
  return {
    alerts,
    row: {
      provider: row.provider, label: row.label, login: row.login ?? null, state: row.state ?? 'ready',
      inUse: row.inUse ?? !row.accountId,
      expiredSession: row.state === 'error',
      active: Boolean(activeEntry),
      contextPressure,
      windows,
      status: row.state === 'error' ? { level: 'critical', text: format.rowError(row.error) } : { text: captured },
      capacity: {
        value: row.capacity ?? '—', note: format.target(settings.target),
        target: row.capacity === null ? 'unknown' : row.capacity >= settings.target ? 'met' : 'short',
      },
    },
  };
}

function creditRows(quota, now) {
  let showClaudeUsage = false;
  const rows = quota.flatMap(row => {
    const summary = row.rateLimitResetCredits;
    const available = availableResetCredits(summary, now).sort((first, second) =>
      (first.expiresAt ?? Infinity) - (second.expiresAt ?? Infinity));
    if (summary?.credits === null && summary.availableCount > 0) {
      return [{ kind: 'summary', label: row.label, text: format.creditsAvailable(summary.availableCount) }];
    }
    return available.map(credit => {
      if (credit.provider === 'claude') showClaudeUsage = true;
      return {
        kind: 'credit',
        account: row.accountId || credit.provider === 'claude' ? row.label : null,
        title: credit.title || text.defaultCreditTitle,
        expiry: creditExpiryLabel(credit.expiresAt, now).replace(/^expires /, 'Expires '),
        expiresAtIso: credit.expiresAt === null ? null : new Date(credit.expiresAt * 1000).toISOString(),
      };
    });
  });
  return { rows, showClaudeUsage };
}

function scheduleRows(schedule, checks, zones) {
  return (schedule?.times ?? []).map(time => {
    const result = checks[time];
    let status = text.scheduled;
    if (result?.checkedAt) status = result.windows.some(window => window.state === 'live') ? text.checkedFresh : text.checkedWaiting;
    if (result?.missedAt) status = text.missed;
    if (result?.skippedAt) status = text.skipped;
    return {
      iso: new Date(time).toISOString(),
      time: format.scheduleTime(zones.zoned.format(time), zoneLabel(zones.zoneName, time)),
      status,
    };
  });
}

export function quotaViewModel(data, { now = Date.now(), timeZone = localTimeZone() } = {}) {
  const { quota, schedule, checks = {}, routes, settings } = data;
  const active = new Map((data.active ?? []).map(entry => [entry.provider, entry]));
  const zones = formatters(timeZone);
  const built = quota.map(row => rowModel(row, settings, active, zones, now));
  const alerts = built.flatMap(entry => entry.alerts).sort((first, second) => severity[second.level] - severity[first.level]);
  const anyLive = quota.some(row => row.windows.some(window => window.state === 'live'));
  const details = alerts.map(alert => format.alertLine(alert.provider, alert.short, displayQuotaPercent(alert.remaining), alert.level));
  if (data.notificationError) details.push(text.notificationFailed);
  const directions = Object.entries(routeNames).map(([key, label]) => {
    const decision = routes[key];
    return { label, status: decision.routeStatus ?? routeStatus(decision, settings.autoRoute), reason: decision.reason };
  });
  return {
    hasProviders: quota.length > 0,
    legend: ['watch', 'low', 'critical'].map(level => ({ level, text: format.legend(level, settings[level]) })),
    rows: built.map(entry => entry.row),
    routes: directions,
    noticeLevel: alerts[0]?.level ?? (anyLive ? 'healthy' : 'unknown'),
    alertTitle: quota.length === 0 ? text.noProviders
      : alerts.length ? format.alertTitle(alerts.length)
      : anyLive ? text.noActiveAlerts : text.waitingForQuota,
    alertDetails: details.join('  /  '),
    estimateNote: quota.length ? format.estimateNote(settings.cost, settings.refreshMinutes) : text.enableProvider,
    credits: creditRows(quota, now),
    schedule: scheduleRows(schedule, checks, zones),
  };
}

const settingsSections = { general: 'general', notifications: 'notifications', accounts: 'accounts', 'auto-route': 'route' };

// Menu bar title checkbox state per provider: unchecked-by-user is kept, and a provider whose monitoring is off is disabled.
export function titleProviderStates(providers, titleProviders) {
  return Object.fromEntries(Object.keys(providers ?? {}).map(provider => [
    provider, { checked: titleProviders?.[provider] ?? true, disabled: providers[provider] === false },
  ]));
}

// '#settings' -> { tab: null } (open on the first tab); '#settings/accounts' -> { tab: 'accounts' }; anything else -> null.
export function parseSettingsHash(hash) {
  const match = /^#settings(?:\/([a-z-]+))?$/.exec(hash ?? '');
  if (!match) return null;
  return { tab: match[1] === undefined ? null : settingsSections[match[1]] ?? null };
}

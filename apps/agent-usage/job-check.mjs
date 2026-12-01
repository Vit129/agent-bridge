import { assessJob } from '../../plugins/agy/scripts/lib/quota-route.mjs';

const round = value => Math.round(value * 10) / 10;

// Used percent per window, derived from the remaining percent in the shared quota cache.
function usedWindows(pool) {
  const used = name => {
    const window = pool?.[name];
    return window?.state === 'live' && Number.isFinite(window.effectiveRemainingPct) ? round(100 - window.effectiveRemainingPct) : null;
  };
  return { fiveHour: used('5h'), sevenDay: used('7d') };
}

// reserved: { agy, claude } percent already running on each side (a number means agy only).
export function jobCheck(shared, { sessions, costPerSession, from = 'agy', thresholds, reserved = 0 }) {
  const agyPool = shared.agy?.activePool || 'gemini';
  return {
    sessions,
    costPerSession,
    from,
    reserved,
    usage: {
      claude: usedWindows(shared.claude?.pools?.default),
      agy: usedWindows(shared.agy?.pools?.[agyPool]),
    },
    job: assessJob(shared, { requested: from, agyPool, sessions, costPerSession, reserved, thresholds }),
  };
}

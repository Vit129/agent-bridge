// Browser-safe Layer 1 core for Auto-Route threshold ordering.
// routeThresholdProblem is kept byte-identical to the copy in plugins/*/scripts/lib/quota-route.mjs;
// architecture-guard compares their source across the two ships.
const routeProviders = ["claude", "agy"];
const defaultRouteThresholds = Object.freeze({
  fiveHour: Object.freeze({ critical: 30, low: 60 }),
  sevenDay: Object.freeze({ critical: 30, weeklyFloor: 10 }),
});

// Merges provider overrides onto the top-level values (defaults fill gaps) and returns the first
// ordering violation as { provider, window, ...numbers }, or null when every provider is ordered.
export function routeThresholdProblem(saved) {
  for (const provider of routeProviders) {
    const own = saved?.providers?.[provider] ?? {};
    const fiveHour = { ...defaultRouteThresholds.fiveHour, ...saved?.fiveHour, ...own.fiveHour };
    const sevenDay = { ...defaultRouteThresholds.sevenDay, ...saved?.sevenDay, ...own.sevenDay };
    if (fiveHour.critical >= fiveHour.low) return { provider, window: "fiveHour", critical: fiveHour.critical, low: fiveHour.low };
    if (sevenDay.weeklyFloor >= sevenDay.critical) return { provider, window: "sevenDay", weeklyFloor: sevenDay.weeklyFloor, critical: sevenDay.critical };
  }
  return null;
}

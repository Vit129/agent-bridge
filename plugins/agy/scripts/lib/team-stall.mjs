// Races one turn against a stall watch. A turn with no output for stallMs is reported once (onStall);
// after a further graceMs it is aborted. The runner gets { signal, touch }: touch() on any output.
export async function watchTurn(start, { stallMs, graceMs, pollMs = 1000, onStall = () => {} }) {
  const controller = new AbortController();
  let last = Date.now();
  let reported = false;
  let stoppedForStall = false;
  let giveUp;
  const gaveUp = new Promise(resolve => { giveUp = resolve; });
  const touch = () => { last = Date.now(); reported = false; };
  const timer = setInterval(() => {
    const quiet = Date.now() - last;
    if (quiet >= stallMs && !reported) {
      reported = true;
      onStall({ quietMs: quiet });
    }
    if (quiet >= stallMs + graceMs && !stoppedForStall) {
      stoppedForStall = true;
      controller.abort();
      giveUp({ exitCode: 1, rendered: "Stopped: no output past the stall limit and grace.", stalled: true });
    }
  }, pollMs);
  try {
    return await Promise.race([Promise.resolve(start({ signal: controller.signal, touch })), gaveUp]);
  } finally {
    clearInterval(timer);
  }
}

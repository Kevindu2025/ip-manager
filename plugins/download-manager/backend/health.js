// Unified health probing across engine adapters. Every engine exposes a
// `probe()` that returns { ok, detail, ...fields }. A hard 4-second budget per
// engine keeps a slow daemon from blocking the request.

async function probeWithBudget(fn) {
  const start = Date.now();
  try {
    const r = await Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, rej) => setTimeout(() => rej(new Error('探测超时')), 4000)),
    ]);
    return { ...r, elapsedMs: Date.now() - start };
  } catch (e) {
    return { ok: false, detail: String(e.message).split('\n')[0].slice(0, 160), elapsedMs: Date.now() - start };
  }
}

async function health(engines) {
  const results = await Promise.all(
    Object.entries(engines).map(async ([key, engine]) => {
      const r = await probeWithBudget(() => engine.probe());
      return [key, { name: engine.name, ...r }];
    }),
  );
  return Object.fromEntries(results);
}

module.exports = { health };

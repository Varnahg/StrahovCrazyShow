// Only rendering uses this default. Keep profiling, worker experiments,
// transport selection and developer tooling on their existing local gates.
export const RENDER_ORIGIN = "https://strahov.reomnik.com";

export function publicRenderer(url) {
  return url?.origin === RENDER_ORIGIN;
}

const loopback = ["127.0.0.1","localhost","[::1]"];
const sightOptions = ["speed60","longSight","horizonLod","clearHorizon","horizonClip"];
const localTrials = ["fastWorld","fastDraw","fastSelection","fastOrder","fastCars","pbrReuse"];

function options(url) {
  const production = publicRenderer(url);
  if (!production && !loopback.includes(url?.hostname)) return;
  return { production, query: new URLSearchParams(url.search) };
}

function enabled(query, key) {
  const values = query.getAll(key);
  return values.length === 1 && values[0] === "1";
}

// Preserve explicit distance profiles, including the short speed60=1 reference.
// An unrelated query (e.g. renderBackend) still opens the regular game.
function defaultCampusView({production, query}) {
  return !sightOptions.some(key => query.has(key)) &&
    (production || !localTrials.some(key => query.has(key)));
}

export function sightProfile(url) {
  const settings = options(url);
  if (!settings) return "standard";
  if (defaultCampusView(settings)) return "campus";
  const {production, query} = settings;
  if (production || !enabled(query,"longSight")) return "standard";
  if (!enabled(query,"horizonLod")) return "long";
  if (!enabled(query,"clearHorizon") || !enabled(query,"speed60")) return "horizon";
  return enabled(query,"horizonClip") ? "clear-clip" : "clear";
}

export function renderOption(url, name) {
  const settings = options(url);
  if (!settings) return false;
  const {production, query} = settings;
  if (name !== "speed60") return production || enabled(query,name);
  if (query.has(name)) return enabled(query,name);
  return production || defaultCampusView(settings);
}

// Only rendering uses this default. Keep profiling, worker experiments,
// transport selection and developer tooling on their existing local gates.
export const RENDER_ORIGIN = "https://strahov.reomnik.com";

export function publicRenderer(url) {
  return url?.origin === RENDER_ORIGIN;
}

export function renderOption(url, name) {
  if (!url) return false;
  const production=publicRenderer(url);
  if (!production && !["127.0.0.1","localhost","[::1]"].includes(url.hostname)) return false;
  const values=new URLSearchParams(url.search).getAll(name);
  if (production && name!=="speed60") return true;
  return values.length===0 ? production : values.length===1 && values[0]==="1";
}

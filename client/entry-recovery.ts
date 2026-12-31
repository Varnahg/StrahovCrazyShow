/** Only used by the initial game imports. Never attach a page-wide reload
 * handler: imports may also fail in optional tools during an active game. */
export type EntryUpdate = { href: string };

type Probe = {
  href: string;
  modules: (html?: string) => string[];
  request: typeof fetch;
};

function moduleSources(html?: string) {
  const tree = html === undefined ? document : new DOMParser().parseFromString(html, "text/html");
  return Array.from(tree.querySelectorAll('script[type="module"][src]'),
    script => script.getAttribute("src") ?? "");
}

const entryPath = /^\/assets\/index-([\w-]{8,32})\.js$/;
const chunkPath = /^\/assets\/[\w.-]+-[\w-]{8,32}\.js$/;
const failedImport = /^(?:Failed to fetch dynamically imported module|error loading dynamically imported module):?\s+(https?:\/\/\S+)$/i;

function entry(modules: string[]) {
  const matches = modules.filter(src => entryPath.test(src));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Verify the Vite shell independently from the renderer. Safari may omit
 * the module URL, so the UI only promises a different available release. */
export async function findEntryUpdate(
  error: unknown,
  owner: AbortSignal,
  probe?: Probe,
): Promise<EntryUpdate | undefined> {
  if (owner.aborted || !(error instanceof TypeError)) return;
  const address = failedImport.exec(error.message)?.[1];
  if (!address && !/^Importing a module script failed\.?$/i.test(error.message)) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timeout = setTimeout(cancel, 3500);
  owner.addEventListener("abort", cancel, { once: true });
  try {
    const { href, modules, request } = probe ?? { href: location.href, modules: moduleSources, request: fetch };
    const page = new URL(href);
    if (!/^https?:$/.test(page.protocol) || page.username || page.password) return;
    const current = entry(modules());
    if (!current) return;
    const { signal } = controller;
    const read = (url: URL, method: "HEAD" | "GET") => request(url, {
      method, signal, cache: "no-store", mode: "same-origin", credentials: "omit",
      redirect: "error", referrerPolicy: "no-referrer",
    });
    if (address) {
      const missing = new URL(address);
      if (missing.origin !== page.origin || missing.username || missing.password ||
          missing.search || missing.hash || !chunkPath.test(missing.pathname)) return;
      const old = await read(missing, "HEAD");
      if (signal.aborted || (old.status !== 404 && old.status !== 410)) return;
    }

    // Neither the failed asset's URL nor the player's query supplies the
    // destination. The cache-buster for the probe carries no private data.
    const check = new URL("/", page);
    check.searchParams.set("entryCheck", String(Date.now()));
    const html = await read(check, "GET");
    if (signal.aborted || html.status !== 200 || !/^text\/html(?:;|$)/i.test(html.headers.get("content-type") ?? "")) return;
    const latest = entry(modules(await html.text()));
    if (signal.aborted || !latest || latest === current) return;
    const file = await read(new URL(latest, page), "HEAD");
    if (signal.aborted || file.status !== 200 ||
        !/^(?:text|application)\/(?:java|ecma)script(?:;|$)/i.test(file.headers.get("content-type") ?? "")) return;
    page.searchParams.set("revive", entryPath.exec(latest)![1]);
    return { href: page.href };
  } catch {
    // A failed probe must never disguise a network error as an update.
    return;
  } finally {
    clearTimeout(timeout);
    owner.removeEventListener("abort", cancel);
  }
}

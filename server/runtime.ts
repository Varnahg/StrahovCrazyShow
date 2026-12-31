import { readFile, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { isAbsolute, join } from "node:path";
import express, { type RequestHandler } from "express";
import { prepareCadDelivery, sendCad } from "./cad-delivery";

export function readServerConfig(env: NodeJS.ProcessEnv = process.env) {
  const host = env.HOST ?? "127.0.0.1";
  const rawPort = env.PORT ?? "2567";
  if (!/^\d+$/.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535)
    throw new Error("PORT must be an integer between 1 and 65535.");
  if (!host || /[\s/\\\0]/.test(host))
    throw new Error("HOST must be a non-empty IP address or hostname.");
  const staticDir = env.STATIC_DIR;
  if (staticDir !== undefined && !isAbsolute(staticDir))
    throw new Error("STATIC_DIR must be an absolute path to the client build.");
  return { host, port: Number(rawPort), staticDir };
}

/** Only the explicit build directory has public paths. */
export async function createStaticClientHandler(
  directory: string,
  loadCad = prepareCadDelivery,
): Promise<RequestHandler> {
  if (!isAbsolute(directory))
    throw new Error("STATIC_DIR must be an absolute path to the client build.");
  const entry = join(directory, "index.html");
  const index = await stat(entry).catch(() => undefined);
  if (!index?.isFile())
    throw new Error(
      "STATIC_DIR must contain a built index.html; run pnpm build first.",
    );
  const cad = await loadCad(directory, process.env.STRAHOV_CAD_TRANSFER_DIR);
  const serve = express.static(directory, {
    dotfiles: "deny",
    fallthrough: false,
    redirect: false,
    maxAge: 0,
    // Public models keep stable filenames, so they must be revalidated too.
    immutable: false,
  });
  return async (req, res, next) => {
    function fail(error?: { status?: number }) {
      if (res.headersSent) return next(error);
      const status = error ? (error.status ?? 500) : 404;
      res.removeHeader("Content-Encoding");
      res.removeHeader("ETag");
      res.setHeader("Cache-Control", "no-store");
      res.status(status).type("text/plain").send(
        status === 404 ? "Not found" : status < 500 ? "Request rejected" : "Internal server error",
      );
    }
    // Docker normalizes mtimes. Two different releases can therefore share
    // both validators used by send. Always deliver the current entry bytes.
    if ((req.method === "GET" || req.method === "HEAD") &&
        (req.path === "/" || req.path === "/index.html")) {
      res.setHeader("Cache-Control", "no-store");
      let html;
      try {
        html = await readFile(entry);
      } catch (error) {
        return fail({ status: (error as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 500 });
      }
      res.type("html").setHeader("Content-Length", html.length);
      res.end(req.method === "HEAD" ? undefined : html);
      return;
    }
    const pair = cad?.get(req.url);
    if (pair && (req.method === "GET" || req.method === "HEAD"))
      return sendCad(pair, req, res, fail, () => serve(req, res, fail));
    serve(req, res, fail);
  };
}

export function createServerReadiness() {
  let state: "starting" | "ready" | "stopping" = "starting";
  return {
    ready() {
      if (state === "starting") state = "ready";
    },
    stop() {
      state = "stopping";
    },
    reply(res: ServerResponse) {
      const ok = state === "ready";
      res
        .writeHead(ok ? 200 : 503, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify({ ok, demo: true }));
    },
  };
}

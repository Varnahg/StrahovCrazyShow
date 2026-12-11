import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  IncomingMessage,
  ServerResponse,
  Server as HttpServer,
  RequestListener,
} from "node:http";
import {
  CRAZY_TYPKA_LIMITS,
  CRAZY_TYPKA_SPEAKER,
  CRAZY_TYPKA_TRANSCRIPT_CONSENT_VERSION,
  isCrazyTypkaRequestSeq,
  isCrazyTypkaReplyTo,
  CURRENT_KNOWLEDGE_SCOPE,
  crazyTypkaScopeKey,
  isCrazyTypkaKnowledgeScope,
  mergeCrazyTypkaSources,
  isCrazyTypkaMonitoringNotice,
  type CrazyTypkaMonitoringNotice,
  type CrazyTypkaKnowledgeScope,
  type CrazyTypkaSource,
  type CrazyTypkaErrorCode,
  type CrazyTypkaChatResponse,
  type CrazyTypkaErrorResponse,
  type CrazyTypkaAnswerBlock,
} from "../shared/crazy-typka";
import {
  createCrazyTypkaProvider,
  CrazyTypkaProviderError,
  CRAZY_TYPKA_REASONING_EFFORTS,
  type CrazyTypkaReasoningEffort,
  type AiHistoryMessage,
  type CrazyTypkaGenerationUsage,
} from "./crazy-typka-provider";
import {
  createDecisionRouter,
  DecisionRouterError,
  type ComplexityDecision,
  type DecisionRouter,
} from "./crazy-typka-decisions";
import {
  assessScope,
  resolvedAnswerMode,
  splitMixedMessage,
  prepareSegmentClassification,
  projectApprovedSegments,
  scopeReply,
  mixedRefusal,
} from "./crazy-typka-scope";
import {
  createConfiguredEvidenceBackend,
  prepareEvidenceQuery,
  isEvidenceFollowUp,
  RagEvidenceError,
  isEvidenceCurrent,
  type AsyncEvidenceBackend,
  type EvidenceSnapshot,
  type CrazyTypkaReplyContext,
} from "./rag-evidence-backend";

export type CrazyTypkaServiceLimits = {
  requestBytes: number;
  requestTimeoutMs: number;
  operationTimeoutMs: number;
  providerTimeoutMs: number;
  providerResponseBytes: number;
  maxActiveRequests: number;
  maxSessions: number;
  maxAddresses: number;
  sessionTtlMs: number;
  requestsPerMinutePerIp: number;
  sessionsPerMinutePerIp: number;
  globalRequestsPerMinute: number;
  messagesPerMinutePerSession: number;
  generationsPerProcess: number;
  embeddingsPerProcess: number;
  embeddingTokenBudget: number;
  decisionsPerProcess: number;
  decisionTokenBudget: number;
  complexGenerationsPerProcess: number;
};
export type CrazyTypkaServiceOptions = {
  env?: NodeJS.ProcessEnv;
  evidenceBackend?: AsyncEvidenceBackend;
  decisionRouter?: DecisionRouter;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  limits?: Partial<CrazyTypkaServiceLimits>;
  monitoring?: {
    notice: CrazyTypkaMonitoringNotice;
    enqueue(exchange: {
      conversationId: string;
      completedAt: number;
      question: string;
      answer: CrazyTypkaChatResponse;
    }): void;
    consent?: {
      register(conversationId: string, consentedAt: number): Promise<void>;
      withdraw(conversationId: string): Promise<void>;
    };
  };
};
const DEFAULT_LIMITS: CrazyTypkaServiceLimits = {
  requestBytes: 8192,
  requestTimeoutMs: 10000,
  operationTimeoutMs: 40000,
  providerTimeoutMs: 15000,
  providerResponseBytes: 65536,
  maxActiveRequests: 4,
  maxSessions: 256,
  maxAddresses: 2048,
  sessionTtlMs: 30 * 60000,
  requestsPerMinutePerIp: 30,
  sessionsPerMinutePerIp: 6,
  globalRequestsPerMinute: 120,
  messagesPerMinutePerSession: 6,
  generationsPerProcess: 500,
  embeddingsPerProcess: 500,
  embeddingTokenBudget: 500000,
  decisionsPerProcess: 500,
  decisionTokenBudget: 1000000,
  complexGenerationsPerProcess: 20,
};
type GenerationTier = "simple" | "complex";
type RoutingFallback =
  | "decision-budget"
  | "decision-timeout"
  | "decision-error"
  | "low-confidence"
  | "missing-local-evidence"
  | "complex-budget";
function usageCounter() {
  return {
    attempts: 0,
    confirmedUsageResponses: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
}
function recordUsage(
  counter: ReturnType<typeof usageCounter>,
  usage: CrazyTypkaGenerationUsage,
) {
  counter.confirmedUsageResponses++;
  counter.inputTokens += usage.inputTokens;
  counter.outputTokens += usage.outputTokens;
  counter.totalTokens += usage.totalTokens;
  counter.cachedInputTokens += usage.cachedInputTokens ?? 0;
  counter.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
  counter.reasoningTokens += usage.reasoningTokens ?? 0;
}
function usageSnapshot(counter: ReturnType<typeof usageCounter>) {
  return {
    ...counter,
    unconfirmedUsageAttempts:
      counter.attempts - counter.confirmedUsageResponses,
  };
}
type Session = {
  expiresAt: number;
  origin: string;
  transcript?: {
    id: string;
    recording: boolean;
    deletion?: Promise<void>;
  };
  history: AiHistoryMessage[];
  messages: number[];
  inflight?: AbortController;
  lastMessage?: { hash: string; at: number };
  nextRequestSeq: number;
  lastOperation?: Operation;
  /** Failed or blocked attempts clear this boundary without retaining rejected text. */
  previousSuccessfulUser?: string;
  contextScope?: CrazyTypkaKnowledgeScope;
  replyAnchor?: CrazyTypkaReplyContext;
  retainedAnswers: RetainedAnswer[];
};
type RetainedAnswer = {
  requestSeq: number;
  scope: CrazyTypkaKnowledgeScope;
  admittedUserTask: string;
  blocks: CrazyTypkaAnswerBlock[];
};
type TerminalResult = {
  status: number;
  body: CrazyTypkaChatResponse | CrazyTypkaErrorResponse;
};
type Operation = {
  seq: number;
  payloadHash: string;
  scope: CrazyTypkaKnowledgeScope;
  evidence?: EvidenceSnapshot;
  terminal?: TerminalResult;
};
type Address = { requests: number[]; sessions: number[] };
function citedSources(
  evidence: EvidenceSnapshot,
  ids: readonly string[],
): CrazyTypkaSource[] {
  const sources = ids.map((id) => {
    const source = evidence.chunks.find((chunk) => chunk.id === id)?.source;
    if (!source) throw new RequestError(502, "invalid-response");
    return source;
  });
  const merged = mergeCrazyTypkaSources(sources);
  if (!merged) throw new RequestError(502, "invalid-response");
  return merged;
}
function clearImplicitContext(session: Session) {
  session.history.length = 0;
  session.previousSuccessfulUser = undefined;
  session.contextScope = undefined;
  session.replyAnchor = undefined;
}
function rememberTerminal(
  session: Session,
  operation: Operation,
  result: TerminalResult,
) {
  // A failed newer USER attempt is a topic boundary. Do not let the generator
  // silently fall back to older successful dialogue, or resend rejected text.
  if (result.status >= 400) {
    clearImplicitContext(session);
    operation.evidence = undefined;
  }
  operation.terminal = result;
}

/** Reuse the bounded, labeled retrieval input so ordinary admission needs no extra moderation round trip. */
export function prepareCrazyTypkaDecisionContext(
  message: string,
  previousUser?: string,
  reply?: CrazyTypkaReplyContext,
  locale: "cs" | "en" = "cs",
): string {
  const split = splitMixedMessage(message, locale);
  if (split.kind === "clarify" && split.reason === "unsplittable")
    return prepareEvidenceQuery(message, previousUser, reply).text;
  // Bind every sentence to the same current request; the final sentence is not a replacement task.
  const data = {
    currentUserMessage: message,
    previousSuccessfulUser: previousUser,
    verifiedReply: reply ? { ...reply } : undefined,
  };
  let text = JSON.stringify(data);
  while (
    Buffer.byteLength(text, "utf8") > 8191 &&
    (data.previousSuccessfulUser || data.verifiedReply)
  ) {
    if (data.verifiedReply && data.verifiedReply.text.length > 32) {
      const characters = Array.from(data.verifiedReply.text);
      data.verifiedReply.text = characters
        .slice(0, Math.floor(characters.length / 2))
        .join("");
    } else if (data.previousSuccessfulUser)
      data.previousSuccessfulUser = undefined;
    else data.verifiedReply = undefined;
    text = JSON.stringify(data);
  }
  return text;
}
export function isCrazyTypkaPath(url: string | undefined) {
  return (
    url === "/api/ai" ||
    url?.startsWith("/api/ai/") === true ||
    url?.startsWith("/api/ai?") === true
  );
}
class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: CrazyTypkaErrorCode,
  ) {
    super(code);
  }
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function firstGreeting(
  message: string,
  locale: "cs" | "en",
): string | undefined {
  if (!/^(?:ahoj|čau|cau|nazdar|dobrý den|hello|hi|hey)[!.?]?$/iu.test(message))
    return undefined;
  return locale === "cs"
    ? "Ahoj! Jsem Crazy Typka, fiktivní AI průvodkyně Strahovem. S čím ti pomůžu? Kopec už máme, teď najdeme cestu."
    : "Hi! I'm Crazy Typka, a fictional AI guide to Strahov. What can I help with? We've got the hill; let's find your way.";
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function trim(timestamps: number[], now: number) {
  while (timestamps.length && timestamps[0] <= now - 60000) timestamps.shift();
}
function parseOrigins(value: string | undefined) {
  const origins = new Set<string>();
  for (const text of value
    ?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean) ?? []) {
    const url = new URL(text);
    if (
      url.origin !== text ||
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error("Invalid CRAZY_TYPKA_ALLOWED_ORIGINS configuration");
    origins.add(text);
  }
  return origins;
}
function originFor(req: IncomingMessage, allowed: Set<string>) {
  const raw = req.headers.origin;
  if (typeof raw !== "string" || raw === "null") return undefined;
  try {
    const origin = new URL(raw);
    if (origin.origin !== raw || !["https:", "http:"].includes(origin.protocol))
      return undefined;
    const host = req.headers.host;
    const scheme = (req.socket as typeof req.socket & { encrypted?: boolean })
      .encrypted
      ? "https"
      : "http";
    const direct =
      host && !/[\s/@\\]/.test(host)
        ? new URL(`${scheme}://${host}`).origin
        : undefined;
    return allowed.has(raw) || raw === direct ? raw : undefined;
  } catch {
    return undefined;
  }
}
function readJson(
  req: IncomingMessage,
  limits: CrazyTypkaServiceLimits,
  signal: AbortSignal,
): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""))
    return Promise.reject(new RequestError(400, "invalid-request"));
  const length = req.headers["content-length"];
  if (
    length !== undefined &&
    (!/^\d+$/.test(length) || Number(length) > limits.requestBytes)
  )
    return Promise.reject(new RequestError(413, "request-too-large"));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0,
      finished = false;
    const timer = setTimeout(
      () => finish(new RequestError(408, "request-timeout")),
      limits.requestTimeoutMs,
    );
    timer.unref();
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      req.off("data", data);
      req.off("end", end);
      req.off("error", failed);
      req.off("aborted", aborted);
      if (error) {
        req.resume();
        reject(error);
        return;
      }
      try {
        resolve(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks, size),
            ) || "{}",
          ),
        );
      } catch {
        reject(new RequestError(400, "invalid-request"));
      }
    };
    const data = (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limits.requestBytes)
        return finish(new RequestError(413, "request-too-large"));
      chunks.push(bytes);
    };
    const end = () => finish(),
      failed = () => finish(new RequestError(400, "invalid-request"));
    const aborted = () => finish(new RequestError(400, "cancelled"));
    const abort = () => finish(new RequestError(409, "cancelled"));
    signal.addEventListener("abort", abort, { once: true });
    req.on("data", data);
    req.on("end", end);
    req.on("error", failed);
    req.on("aborted", aborted);
    if (signal.aborted) abort();
  });
}

export function createCrazyTypkaService(
  options: CrazyTypkaServiceOptions = {},
) {
  const env = options.env ?? process.env,
    now = options.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const notice = options.monitoring?.notice;
  const monitoring = isCrazyTypkaMonitoringNotice(notice) &&
    (notice.noticeVersion !== CRAZY_TYPKA_TRANSCRIPT_CONSENT_VERSION ||
      options.monitoring?.consent)
    ? options.monitoring
    : undefined;
  const transcriptConsent =
    monitoring?.notice.noticeVersion === CRAZY_TYPKA_TRANSCRIPT_CONSENT_VERSION
      ? monitoring.consent
      : undefined;
  for (const [key, value] of Object.entries(limits)) {
    const minimum = [
      "decisionsPerProcess",
      "decisionTokenBudget",
      "complexGenerationsPerProcess",
    ].includes(key)
      ? 0
      : 1;
    if (!Number.isSafeInteger(value) || value < minimum)
      throw new Error("Invalid AI limits");
  }
  const configuredCap = env.CRAZY_TYPKA_GENERATIONS_PER_PROCESS;
  if (configuredCap !== undefined) {
    if (!/^[1-9]\d{0,5}$/.test(configuredCap))
      throw new Error("Invalid CRAZY_TYPKA_GENERATIONS_PER_PROCESS");
    limits.generationsPerProcess = Math.min(
      limits.generationsPerProcess,
      Number(configuredCap),
    );
  }
  for (const [key, variable] of [
    ["embeddingsPerProcess", "CRAZY_TYPKA_EMBEDDINGS_PER_PROCESS"],
    ["embeddingTokenBudget", "CRAZY_TYPKA_EMBEDDING_TOKEN_BUDGET"],
  ] as const) {
    const raw = env[variable];
    if (raw !== undefined) {
      if (!/^[1-9]\d{0,8}$/.test(raw))
        throw new Error("Invalid AI budget configuration");
      limits[key] = Math.min(limits[key], Number(raw));
    }
  }
  for (const [key, variable] of [
    ["decisionsPerProcess", "CRAZY_TYPKA_DECISIONS_PER_PROCESS"],
    ["decisionTokenBudget", "CRAZY_TYPKA_DECISION_TOKEN_BUDGET"],
    [
      "complexGenerationsPerProcess",
      "CRAZY_TYPKA_COMPLEX_GENERATIONS_PER_PROCESS",
    ],
  ] as const) {
    const raw = env[variable];
    if (raw !== undefined && !/^(?:0|[1-9]\d{0,8})$/.test(raw))
      throw new Error("Invalid routing budget configuration");
    limits[key] = Math.min(
      limits[key],
      DEFAULT_LIMITS[key],
      raw === undefined ? Infinity : Number(raw),
    );
  }
  // Initial candidate; operator calibration is separate from this routing policy.
  const complexThreshold = Number(env.CRAZY_TYPKA_COMPLEX_THRESHOLD ?? "0.80");
  if (
    !Number.isFinite(complexThreshold) ||
    complexThreshold < 0.5 ||
    complexThreshold > 1
  )
    throw new Error("Invalid complexity threshold");
  const enabled =
    env.CRAZY_TYPKA_ENABLED === "1" &&
    !!env.OPENAI_API_KEY?.trim() &&
    !!env.OPENAI_MODEL?.trim();
  const origins = parseOrigins(env.CRAZY_TYPKA_ALLOWED_ORIGINS);
  const reasoningEffort = env.OPENAI_REASONING_EFFORT?.trim() || undefined;
  const complexReasoningEffort =
    env.OPENAI_COMPLEX_REASONING_EFFORT?.trim() || "low";
  for (const effort of [reasoningEffort, complexReasoningEffort])
    if (
      effort &&
      !CRAZY_TYPKA_REASONING_EFFORTS.includes(
        effort as CrazyTypkaReasoningEffort,
      )
    )
      throw new Error("Invalid generation reasoning effort");
  const providerOptions = {
    apiKey: env.OPENAI_API_KEY?.trim() ?? "",
    fetch: options.fetch,
    timeoutMs: limits.providerTimeoutMs,
    responseBytes: limits.providerResponseBytes,
  };
  const provider = createCrazyTypkaProvider({
    ...providerOptions,
    model: env.OPENAI_MODEL?.trim() ?? "",
    reasoningEffort: reasoningEffort as CrazyTypkaReasoningEffort | undefined,
  });
  const complexProvider = createCrazyTypkaProvider({
    ...providerOptions,
    model: env.OPENAI_COMPLEX_MODEL?.trim() || "gpt-6.1-sol",
    reasoningEffort: complexReasoningEffort as CrazyTypkaReasoningEffort,
    maxOutputTokens: 4096,
  });
  const router = enabled
    ? (options.decisionRouter ??
      createDecisionRouter({
        apiKey: providerOptions.apiKey,
        fetch: options.fetch,
      }))
    : undefined;
  const backend = enabled
    ? (options.evidenceBackend ??
      createConfiguredEvidenceBackend(env, options.fetch))
    : undefined;
  const sessions = new Map<string, Session>(),
    addresses = new Map<string, Address>();
  const globalRequests: number[] = [];
  const active = new Set<AbortController>();
  const pending = new Set<Promise<boolean>>();
  const decisions = usageCounter();
  const generationUsage = {
    simple: usageCounter(),
    complex: usageCounter(),
  };
  const routingFallbacks: Record<RoutingFallback, number> = {
    "decision-budget": 0,
    "decision-timeout": 0,
    "decision-error": 0,
    "low-confidence": 0,
    "missing-local-evidence": 0,
    "complex-budget": 0,
  };
  let reservedDecisionInputBytes = 0;
  let closed = false,
    generations = 0,
    embeddingAttempts = 0,
    reservedEmbeddingTokens = 0,
    confirmedEmbeddingTokens = 0;
  function prune() {
    const instant = now();
    for (const [key, session] of sessions)
      if (session.expiresAt <= instant) {
        session.inflight?.abort();
        sessions.delete(key);
      }
    for (const [ip, state] of addresses) {
      trim(state.requests, instant);
      trim(state.sessions, instant);
      if (!state.requests.length && !state.sessions.length)
        addresses.delete(ip);
    }
    trim(globalRequests, instant);
  }
  function admission(req: IncomingMessage, issueSession: boolean) {
    prune();
    if (active.size >= limits.maxActiveRequests)
      throw new RequestError(503, "busy");
    const ip = req.socket.remoteAddress ?? "unknown";
    let state = addresses.get(ip);
    if (!state) {
      if (addresses.size >= limits.maxAddresses)
        throw new RequestError(429, "rate-limited");
      state = { requests: [], sessions: [] };
      addresses.set(ip, state);
    }
    if (
      state.requests.length >= limits.requestsPerMinutePerIp ||
      globalRequests.length >= limits.globalRequestsPerMinute ||
      (issueSession && state.sessions.length >= limits.sessionsPerMinutePerIp)
    )
      throw new RequestError(429, "rate-limited");
    state.requests.push(now());
    globalRequests.push(now());
    if (issueSession) state.sessions.push(now());
  }
  function sessionFor(token: unknown, origin: string) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token))
      throw new RequestError(401, "session-expired");
    const key = hash(token),
      session = sessions.get(key);
    if (!session || session.expiresAt <= now() || session.origin !== origin)
      throw new RequestError(401, "session-expired");
    return { key, session };
  }
  async function processRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    if (!isCrazyTypkaPath(req.url)) return false;
    for (const name of [
      "Access-Control-Allow-Origin",
      "Access-Control-Allow-Credentials",
      "Access-Control-Allow-Methods",
      "Access-Control-Allow-Headers",
      "Access-Control-Max-Age",
    ])
      res.removeHeader(name);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Vary", "Origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const reply = (status: number, body?: unknown) => {
      if (!res.destroyed && !res.writableEnded)
        res
          .writeHead(status)
          .end(body === undefined ? undefined : JSON.stringify(body));
      return true;
    };
    let controller: AbortController | undefined,
      operationTimer: ReturnType<typeof setTimeout> | undefined;
    let inflight: Session | undefined,
      operationTimedOut = false;
    let accepted:
      | { key: string; session: Session; operation: Operation; question: string }
      | undefined;
    const terminalReply = (
      status: number,
      body: CrazyTypkaChatResponse | CrazyTypkaErrorResponse,
    ) => {
      if (
        accepted &&
        sessions.get(accepted.key) === accepted.session &&
        accepted.session.lastOperation === accepted.operation &&
        accepted.session.expiresAt > now()
      ) {
        rememberTerminal(accepted.session, accepted.operation, {
          status,
          body,
        });
        const transcript = accepted.session.transcript;
        if (
          monitoring &&
          transcript?.recording &&
          status === 200 &&
          "speaker" in body &&
          !res.destroyed &&
          !res.writableEnded
        ) {
          try {
            monitoring.enqueue({
              conversationId: transcript.id,
              completedAt: now(),
              question: accepted.question,
              answer: body,
            });
          } catch {
            // Optional monitoring must not change the response to the player.
          }
        }
      }
      return reply(status, body);
    };
    const disconnected = () => controller?.abort();
    try {
      const withdrawConsent = req.url === "/api/ai/consent/withdraw";
      if (
        !(withdrawConsent && transcriptConsent) &&
        !["/api/ai/status", "/api/ai/session", "/api/ai/chat"].includes(
          req.url ?? "",
        )
      )
        return reply(404, { error: "not-found" });
      if (req.url === "/api/ai/status" && req.method === "GET") {
        const origin = originFor(req, origins);
        if (req.headers.origin && !origin)
          return reply(403, { error: "origin-rejected" });
        if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
        const available = enabled && !closed && (await backend!.ready());
        return reply(200, {
          enabled: available && !closed,
          ...(available && !closed && monitoring ? { monitoring: monitoring.notice } : {}),
        });
      }
      const origin = originFor(req, origins);
      if (!origin) return reply(403, { error: "origin-rejected" });
      res.setHeader("Access-Control-Allow-Origin", origin);
      const methods =
        req.url === "/api/ai/session"
          ? ["POST", "DELETE"]
          : req.url === "/api/ai/chat" || withdrawConsent
            ? ["POST"]
            : ["GET"];
      if (req.method === "OPTIONS") {
        const method = req.headers["access-control-request-method"];
        const headers = req.headers["access-control-request-headers"];
        if (
          typeof method !== "string" ||
          !methods.includes(method) ||
          (typeof headers === "string" &&
            headers
              .split(",")
              .some(
                (header) =>
                  !["content-type", "authorization"].includes(
                    header.trim().toLowerCase(),
                  ),
              ))
        )
          return reply(403, { error: "origin-rejected" });
        res.setHeader("Access-Control-Allow-Methods", methods.join(", "));
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization",
        );
        return reply(204);
      }
      if (!methods.includes(req.method ?? ""))
        return reply(405, { error: "method-not-allowed" });
      if (!enabled || closed) return reply(503, { error: "unavailable" });
      if (req.method === "DELETE" || withdrawConsent) {
        const authorization = req.headers.authorization;
        const { key, session } = sessionFor(
          authorization?.startsWith("Bearer ")
            ? authorization.slice(7)
            : undefined,
          origin,
        );
        if (withdrawConsent && transcriptConsent) {
          if (
            req.headers["transfer-encoding"] !== undefined ||
            (req.headers["content-length"] !== undefined &&
              req.headers["content-length"] !== "0")
          )
            return reply(400, { error: "invalid-request" });
          const transcript = session.transcript;
          if (!transcript) return reply(204);
          // Stop new capture even when the database is unavailable or busy.
          transcript.recording = false;
          if (!transcript.deletion) {
            admission(req, false);
            controller = new AbortController();
            active.add(controller);
            transcript.deletion = transcriptConsent.withdraw(transcript.id)
              .then(() => { session.transcript = undefined; })
              .finally(() => { transcript.deletion = undefined; });
          }
          try {
            await transcript.deletion;
          } catch {
            throw new RequestError(503, "unavailable");
          }
          return reply(204);
        }
        // Reset remains possible while admission slots are full: it releases resources.
        sessions.delete(key);
        session.inflight?.abort();
        clearImplicitContext(session);
        session.retainedAnswers.length = 0;
        session.lastOperation = undefined;
        return reply(204);
      }
      const issueSession = req.url === "/api/ai/session";
      admission(req, issueSession); // Before body collection or any paid provider work.
      if (issueSession && sessions.size >= limits.maxSessions)
        throw new RequestError(503, "busy");
      controller = new AbortController();
      active.add(controller);
      req.on("aborted", disconnected);
      res.on("close", disconnected);
      operationTimer = setTimeout(() => {
        operationTimedOut = true;
        controller?.abort();
      }, limits.operationTimeoutMs);
      operationTimer.unref();
      const body = await readJson(req, limits, controller.signal);
      if (closed || controller.signal.aborted)
        throw new RequestError(409, "cancelled");
      if (!object(body)) throw new RequestError(400, "invalid-request");
      if (issueSession) {
        if (!(await backend!.ready(controller.signal)))
          throw new RequestError(503, "unavailable");
        if (closed || controller.signal.aborted)
          throw new RequestError(409, "cancelled");
        const noticeVersion = body.monitoringNoticeVersion;
        const consentVersion = body.monitoringConsentVersion;
        if (
          Object.keys(body).some(
            (key) => key !== "monitoringNoticeVersion" && key !== "monitoringConsentVersion",
          ) ||
          (noticeVersion !== undefined && !isCrazyTypkaRequestSeq(noticeVersion)) ||
          (consentVersion !== undefined && !isCrazyTypkaRequestSeq(consentVersion)) ||
          (noticeVersion !== undefined && consentVersion !== undefined)
        )
          throw new RequestError(400, "invalid-request");
        const consentRequested = consentVersion === CRAZY_TYPKA_TRANSCRIPT_CONSENT_VERSION;
        let transcript: Session["transcript"];
        if (transcriptConsent && consentRequested) {
          const id = randomUUID();
          try {
            await transcriptConsent.register(id, now());
            transcript = { id, recording: true };
          } catch {
            // A failed registration leaves the conversation unrecorded.
          }
          if (closed || controller.signal.aborted || sessions.size >= limits.maxSessions) {
            if (transcript) await transcriptConsent.withdraw(id).catch(() => {});
            if (closed || controller.signal.aborted)
              throw new RequestError(409, "cancelled");
            throw new RequestError(503, "busy");
          }
        } else if (
          monitoring &&
          !transcriptConsent &&
          noticeVersion === monitoring.notice.noticeVersion
        ) {
          transcript = { id: randomUUID(), recording: true };
        }
        // Recheck after asynchronous uploads: other admitted requests may have issued sessions.
        if (sessions.size >= limits.maxSessions)
          throw new RequestError(503, "busy");
        const token = randomBytes(32).toString("hex"),
          expiresAt = now() + limits.sessionTtlMs;
        sessions.set(hash(token), {
          expiresAt,
          origin,
          transcript,
          history: [],
          messages: [],
          nextRequestSeq: 1,
          retainedAnswers: [],
          previousSuccessfulUser: undefined,
        });
        return reply(201, {
          token,
          expiresAt,
          ...(consentRequested ? { monitoringConsentAccepted: Boolean(transcript) } : {}),
          ...(consentRequested && transcript
            ? { monitoringTranscriptReference: transcript.id }
            : {}),
        });
      }
      if (
        Object.keys(body).some(
          (key) =>
            ![
              "token",
              "requestSeq",
              "message",
              "locale",
              "knowledgeScope",
              "replyTo",
            ].includes(key),
        ) ||
        typeof body.message !== "string" ||
        !body.message.trim() ||
        body.message.length > CRAZY_TYPKA_LIMITS.messageChars ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(body.message) ||
        (body.locale !== "cs" && body.locale !== "en") ||
        !isCrazyTypkaRequestSeq(body.requestSeq) ||
        (body.knowledgeScope !== undefined &&
          !isCrazyTypkaKnowledgeScope(body.knowledgeScope)) ||
        (body.replyTo !== undefined && !isCrazyTypkaReplyTo(body.replyTo))
      )
        throw new RequestError(400, "invalid-request");
      const { key, session } = sessionFor(body.token, origin);
      const scope =
        body.knowledgeScope === undefined
          ? CURRENT_KNOWLEDGE_SCOPE
          : Object.freeze({
              ...(body.knowledgeScope as CrazyTypkaKnowledgeScope),
            });
      const replyTo =
        body.replyTo === undefined
          ? undefined
          : Object.freeze({
              requestSeq: body.replyTo.requestSeq,
              blockId: body.replyTo.blockId,
            });
      const message = body.message.trim(),
        payloadHash = hash(
          JSON.stringify([
            message,
            body.locale,
            crazyTypkaScopeKey(scope),
            replyTo ?? null,
          ]),
        );
      const previous = session.lastOperation;
      if (previous?.seq === body.requestSeq) {
        if (previous.payloadHash !== payloadHash)
          throw new RequestError(409, "request-conflict");
        if (!previous.terminal) throw new RequestError(409, "busy");
        if (session.inflight) throw new RequestError(409, "busy");
        session.inflight = controller;
        inflight = session;
        const current =
          previous.terminal.status >= 400 ||
          !previous.evidence ||
          ((await backend!.validate(
            previous.evidence,
            now(),
            controller.signal,
          )) &&
            isEvidenceCurrent(previous.evidence, now()));
        if (
          controller.signal.aborted ||
          sessions.get(key) !== session ||
          session.lastOperation !== previous ||
          session.expiresAt <= now()
        )
          throw new RequestError(401, "session-expired");
        if (!current)
          rememberTerminal(session, previous, {
            status: 409,
            body: { error: "response-expired", requestSeq: previous.seq },
          });
        return reply(previous.terminal.status, previous.terminal.body);
      }
      if (body.requestSeq !== session.nextRequestSeq)
        throw new RequestError(409, "request-out-of-order");
      if (session.inflight) throw new RequestError(409, "busy");
      trim(session.messages, now());
      const digest = hash(
        JSON.stringify([
          message.toLocaleLowerCase("cs"),
          crazyTypkaScopeKey(scope),
          replyTo ?? null,
        ]),
      );
      if (
        session.messages.length >= limits.messagesPerMinutePerSession ||
        (session.lastMessage?.hash === digest &&
          now() - session.lastMessage.at < 10000)
      )
        throw new RequestError(429, "rate-limited");
      const greeting =
        !replyTo &&
        !previous &&
        session.nextRequestSeq === 1 &&
        !session.history.length
          ? firstGreeting(message, body.locale)
          : undefined;
      session.messages.push(now());
      session.lastMessage = { hash: digest, at: now() };
      session.inflight = controller;
      inflight = session;
      const operation: Operation = {
        seq: body.requestSeq,
        payloadHash,
        scope,
        evidence: undefined,
      };
      session.lastOperation = operation;
      session.nextRequestSeq++;
      accepted = { key, session, operation, question: message };
      if (
        (session.contextScope &&
          crazyTypkaScopeKey(session.contextScope) !==
            crazyTypkaScopeKey(scope)) ||
        session.retainedAnswers.some(
          (answer) =>
            crazyTypkaScopeKey(answer.scope) !== crazyTypkaScopeKey(scope),
        )
      ) {
        clearImplicitContext(session);
        session.retainedAnswers.length = 0;
      }
      let replyContext: CrazyTypkaReplyContext | undefined;
      if (replyTo) {
        const target = session.retainedAnswers.find(
          (answer) =>
            answer.requestSeq === replyTo.requestSeq &&
            crazyTypkaScopeKey(answer.scope) === crazyTypkaScopeKey(scope),
        );
        const block = target?.blocks.find(
          (block) => block.id === replyTo.blockId && block.sourceIds.length > 0,
        );
        if (!target || !block) throw new RequestError(409, "reply-unavailable");
        replyContext = Object.freeze({
          admittedUserTask: target.admittedUserTask,
          text: block.text,
        });
      } else if (isEvidenceFollowUp(message))
        replyContext = session.replyAnchor;
      if (greeting) {
        session.contextScope = scope;
        session.history.push(
          { role: "user", content: message },
          { role: "assistant", content: greeting },
        );
        return terminalReply(200, {
          speaker: CRAZY_TYPKA_SPEAKER,
          text: greeting,
          sources: [],
          requestSeq: operation.seq,
        });
      }
      const localReply = (
        kind: "off_topic" | "objectifying_people" | "clarify",
      ) => {
        clearImplicitContext(session);
        return terminalReply(200, {
          speaker: CRAZY_TYPKA_SPEAKER,
          text: scopeReply(kind, body.locale as "cs" | "en"),
          sources: [],
          requestSeq: operation.seq,
        });
      };
      const admittedPreviousUser = session.previousSuccessfulUser;
      if (!admittedPreviousUser && !replyContext && isEvidenceFollowUp(message))
        return localReply("clarify");
      const classificationText = prepareCrazyTypkaDecisionContext(
        message,
        admittedPreviousUser,
        replyContext,
        body.locale as "cs" | "en",
      );
      await provider.moderateInput(classificationText, controller.signal);
      const operationActive = () =>
        !closed &&
        sessions.get(key) === session &&
        session.expiresAt > now() &&
        !controller?.signal.aborted;
      const assertOperationActive = () => {
        if (!operationActive()) throw new RequestError(409, "cancelled");
      };
      assertOperationActive();
      const decisionOptions = {
        signal: controller.signal,
        safetyIdentifier: key,
        onAttempt: (inputBytes: number) => {
          assertOperationActive();
          if (
            !Number.isSafeInteger(inputBytes) ||
            inputBytes < 1 ||
            decisions.attempts >= limits.decisionsPerProcess ||
            reservedDecisionInputBytes + inputBytes > limits.decisionTokenBudget
          )
            throw new RequestError(503, "budget-exhausted");
          decisions.attempts++;
          reservedDecisionInputBytes += inputBytes;
        },
      };
      const classify = async <T extends { usage: ComplexityDecision["usage"] }>(
        run: () => Promise<T>,
      ): Promise<T> => {
        try {
          const result = await run();
          recordUsage(decisions, result.usage);
          assertOperationActive();
          return result;
        } catch (error) {
          assertOperationActive();
          if (error instanceof RequestError) {
            if (error.code === "budget-exhausted")
              routingFallbacks["decision-budget"]++;
            throw error;
          }
          if (
            error instanceof DecisionRouterError &&
            error.code === "cancelled"
          )
            throw new RequestError(409, "cancelled");
          const timeout =
            error instanceof DecisionRouterError &&
            error.code === "request-timeout";
          routingFallbacks[timeout ? "decision-timeout" : "decision-error"]++;
          throw new RequestError(
            timeout ? 504 : 502,
            timeout ? "request-timeout" : "provider-unavailable",
          );
        }
      };
      let decision = await classify(() =>
        router!.classify(classificationText, decisionOptions),
      );
      let admittedMessage = message,
        appendedReply: string | undefined;
      const scopeDecision = assessScope(decision);
      if (scopeDecision !== "allowed" && scopeDecision !== "mixed")
        return localReply(scopeDecision);
      if (scopeDecision === "mixed") {
        const split = splitMixedMessage(message, body.locale as "cs" | "en");
        if (split.kind !== "segments") return localReply("clarify");
        let segmentInput;
        try {
          segmentInput = prepareSegmentClassification(
            classificationText,
            split.segments,
            {
              previousSuccessfulUser: admittedPreviousUser,
              verifiedReply: replyContext,
            },
          );
        } catch (error) {
          if (
            error instanceof DecisionRouterError &&
            error.code === "request-too-large"
          )
            return localReply("clarify");
          throw error;
        }
        await provider.moderateInput(segmentInput.text, controller.signal);
        const result = await classify(() =>
          router!.classifySegments(segmentInput, decisionOptions),
        );
        const projected = projectApprovedSegments(split.segments, result);
        if (projected.kind !== "allowed") return localReply("clarify");
        admittedMessage = projected.message;
        decision = { ...decision, ...projected.decision };
        if (projected.hasRejected) {
          appendedReply = projected.rejectedKinds.includes(
            "objectifying_people",
          )
            ? scopeReply("objectifying_people", body.locale as "cs" | "en")
            : mixedRefusal(body.locale as "cs" | "en");
          clearImplicitContext(session);
          if (!replyTo) replyContext = undefined;
        }
      }
      const answerMode = resolvedAnswerMode(decision);
      if (generations >= limits.generationsPerProcess)
        throw new RequestError(503, "budget-exhausted");
      const query = prepareEvidenceQuery(
        admittedMessage,
        admittedPreviousUser,
        replyContext,
        answerMode,
      );
      // Projection and quote context change the exact query; moderate it before embedding.
      if (query.text !== classificationText)
        await provider.moderateInput(query.text, controller.signal);
      assertOperationActive();
      operation.evidence = await backend!.search(query, {
        signal: controller.signal,
        now: now(),
        user: key,
        scope,
        onEmbeddingAttempt: (inputBytes) => {
          // Preserve cancellation across the evidence backend's typed boundary.
          if (!operationActive()) throw new RagEvidenceError("cancelled");
          if (
            !Number.isSafeInteger(inputBytes) ||
            inputBytes < 1 ||
            embeddingAttempts >= limits.embeddingsPerProcess ||
            reservedEmbeddingTokens + inputBytes > limits.embeddingTokenBudget
          )
            throw new RagEvidenceError("budget-exhausted");
          embeddingAttempts++;
          reservedEmbeddingTokens += inputBytes;
        },
        onEmbeddingUsage: (usage) => {
          confirmedEmbeddingTokens += usage.totalTokens;
        },
      });
      if (
        !(await backend!.validate(
          operation.evidence,
          now(),
          controller.signal,
        )) ||
        !isEvidenceCurrent(operation.evidence, now())
      )
        throw new RequestError(409, "response-expired");
      if (
        previous?.evidence &&
        previous.evidence.snapshot?.id !== operation.evidence.snapshot?.id
      )
        session.history.length = 0;
      const evidence = operation.evidence.chunks;
      assertOperationActive();
      let tier: GenerationTier = "simple";
      if (decision) {
        if (decision.complexProbability < complexThreshold)
          routingFallbacks["low-confidence"]++;
        // An empty retrieval is never a reason to escalate. With no local
        // evidence require confident absence of a local-facts dependency.
        else if (
          !evidence.length &&
          decision.localSourcesProbability + complexThreshold > 1
        )
          routingFallbacks["missing-local-evidence"]++;
        else if (
          generationUsage.complex.attempts >=
          limits.complexGenerationsPerProcess
        )
          routingFallbacks["complex-budget"]++;
        else tier = "complex";
      }
      const selectedProvider = tier === "complex" ? complexProvider : provider;
      const answer = await selectedProvider.generate({
        message: admittedMessage,
        locale: body.locale as "cs" | "en",
        history: session.history,
        evidence,
        scope,
        answerMode,
        replyContext,
        maxParts: CRAZY_TYPKA_LIMITS.answerBlocks - (appendedReply ? 1 : 0),
        maxAnswerChars:
          CRAZY_TYPKA_LIMITS.answerChars -
          (appendedReply ? appendedReply.length + 2 : 0),
        now: now(),
        safetyIdentifier: key,
        signal: controller.signal,
        onGenerationStart: () => {
          assertOperationActive();
          if (generations >= limits.generationsPerProcess)
            throw new RequestError(503, "budget-exhausted");
          generations++; // Counts actual generation attempts, including upstream errors; no refund/retry.
          // Selection and reservation are synchronous; no await allows another
          // request to take the final complex slot before this HTTP attempt.
          generationUsage[tier].attempts++;
        },
        onGenerationUsage: (usage) => recordUsage(generationUsage[tier], usage),
      });
      assertOperationActive();
      if (
        !(await backend!.validate(
          operation.evidence,
          now(),
          controller.signal,
        )) ||
        !isEvidenceCurrent(operation.evidence, now())
      )
        throw new RequestError(409, "response-expired");
      assertOperationActive();
      session.previousSuccessfulUser = query.filterText;
      session.contextScope = scope;
      session.replyAnchor =
        replyContext && answer.parts.some((part) => part.sourceIds.length)
          ? Object.freeze({
              admittedUserTask: query.filterText,
              text: answer.text,
            })
          : undefined;
      session.history.push(
        { role: "user", content: admittedMessage },
        { role: "assistant", content: answer.text },
      );
      session.history.splice(
        0,
        Math.max(
          0,
          session.history.length - CRAZY_TYPKA_LIMITS.historyTurns * 2,
        ),
      );
      const sources = citedSources(operation.evidence, answer.sourceIds);
      const blocks: CrazyTypkaAnswerBlock[] = answer.parts.map((part) => ({
        id: randomBytes(16).toString("hex"),
        text: part.text,
        sourceIds: [
          ...new Set(
            part.sourceIds.map((id) => {
              const source = operation.evidence!.chunks.find(
                (chunk) => chunk.id === id,
              )?.source;
              if (!source) throw new RequestError(502, "invalid-response");
              return source.id;
            }),
          ),
        ],
      }));
      if (appendedReply)
        blocks.push({
          id: randomBytes(16).toString("hex"),
          text: appendedReply,
          sourceIds: [],
        });
      const result: CrazyTypkaChatResponse = {
        speaker: CRAZY_TYPKA_SPEAKER,
        text: blocks.map((block) => block.text).join("\n\n"),
        blocks,
        sources,
        requestSeq: operation.seq,
      };
      if (blocks.some((block) => block.sourceIds.length)) {
        session.retainedAnswers.push({
          requestSeq: operation.seq,
          scope,
          admittedUserTask: query.filterText,
          blocks,
        });
        session.retainedAnswers.splice(
          0,
          Math.max(
            0,
            session.retainedAnswers.length - CRAZY_TYPKA_LIMITS.historyTurns,
          ),
        );
      }
      return terminalReply(200, result);
    } catch (error) {
      const code = operationTimedOut
        ? "request-timeout"
        : error instanceof RequestError ||
            error instanceof CrazyTypkaProviderError ||
            error instanceof RagEvidenceError
          ? error.code
          : "provider-unavailable";
      const status = operationTimedOut
        ? 408
        : error instanceof RequestError
          ? error.status
          : code === "blocked"
            ? 422
            : code === "cancelled" || code === "response-expired"
              ? 409
              : code === "request-timeout"
                ? 504
                : code === "budget-exhausted"
                  ? 503
                  : 502;
      if (code === "rate-limited") res.setHeader("Retry-After", "60");
      return terminalReply(status, {
        error: code,
        ...(accepted ? { requestSeq: accepted.operation.seq } : {}),
        ...(code === "rate-limited" ? { retryAfterSeconds: 60 } : {}),
      });
    } finally {
      if (operationTimer) clearTimeout(operationTimer);
      req.off("aborted", disconnected);
      res.off("close", disconnected);
      if (inflight && inflight.inflight === controller)
        inflight.inflight = undefined;
      if (controller) {
        active.delete(controller);
        controller.abort();
      }
    }
  }
  // One unref'ed sweep also forgets idle histories without waiting for another
  // request. Expiry checks on every use remain authoritative between sweeps.
  const expiryTimer = setInterval(prune, Math.min(60000, limits.sessionTtlMs));
  expiryTimer.unref();
  return {
    handle(req: IncomingMessage, res: ServerResponse) {
      const work = processRequest(req, res);
      pending.add(work);
      void work.finally(() => pending.delete(work)).catch(() => {});
      return work;
    },
    usage() {
      return {
        embeddingAttempts,
        reservedEmbeddingTokens,
        confirmedEmbeddingTokens,
        generationAttempts: generations,
        decisions: {
          ...usageSnapshot(decisions),
          reservedInputBytes: reservedDecisionInputBytes,
        },
        generations: {
          simple: usageSnapshot(generationUsage.simple),
          complex: usageSnapshot(generationUsage.complex),
        },
        routingFallbacks: { ...routingFallbacks },
      };
    },
    async close() {
      closed = true;
      clearInterval(expiryTimer);
      for (const controller of active) controller.abort();
      sessions.clear();
      addresses.clear();
      globalRequests.length = 0;
      await Promise.allSettled([...pending, backend?.close()]);
    },
  };
}

/** AI is optional: invalid operator configuration must not stop the game server. */
export function createOptionalCrazyTypkaService(
  options: CrazyTypkaServiceOptions = {},
  onInvalidConfiguration: () => void = () => {},
) {
  try {
    return createCrazyTypkaService(options);
  } catch {
    // Do not expose parser errors or raw env values to a logger/browser.
    try {
      onInvalidConfiguration();
    } catch {
      /* diagnostics cannot stop the game */
    }
    return createCrazyTypkaService({ env: {} });
  }
}

/** Colyseus 0.18 applies CORS/OPTIONS before Express. Give only AI its own dispatcher. */
export function attachCrazyTypkaHttpRoute(
  http: HttpServer,
  service: Pick<ReturnType<typeof createCrazyTypkaService>, "handle">,
) {
  const listeners = http.listeners("request");
  if (listeners.length !== 1)
    throw new Error(
      "Expected one initialized HTTP dispatcher before mounting AI",
    );
  const forward = listeners[0] as RequestListener;
  http.removeListener("request", forward);
  http.on("request", (req, res) => {
    if (!isCrazyTypkaPath(req.url)) {
      forward.call(http, req, res);
      return;
    }
    const unavailable = () => {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.writeHead(503).end(JSON.stringify({ error: "unavailable" }));
      } else res.end();
    };
    void service.handle(req, res).then((handled) => {
      if (!handled) unavailable();
    }, unavailable);
  });
}

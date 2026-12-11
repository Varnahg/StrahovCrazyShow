export type AuthorityTrace = { id: string; sentAtMs: number };
const wireId = /^stx-[ai]-[0-9a-f]{16}-[1-9][0-9]{0,14}~$/;
const wireTokens = /stx-[ai]-[0-9a-f]{16}-[1-9][0-9]{0,14}~/g;
const decoder = new TextDecoder();
export const wireNow = () => performance.timeOrigin + performance.now();
export const isWireTraceId = (value: unknown): value is string =>
  typeof value === "string" && wireId.test(value);

/** Payload is scanned in memory only. The observer keeps diagnostic markers. */
export function wireTraceIds(value: unknown): string[] {
  const view = value instanceof ArrayBuffer ? new Uint8Array(value)
    : ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : undefined;
  if (!view || view.byteLength > 1024 * 1024) return [];
  return [...new Set(decoder.decode(view).match(wireTokens) ?? [])];
}

/** Only diagnostic identity and timing cross this boundary. No player state. */
export function authorityTraceFields(packet: { tick: number; inputEpoch: number; trace?: unknown }) {
  const value = packet.trace;
  if (!value || typeof value !== "object") return undefined;
  const { id, sentAtMs } = value as Partial<AuthorityTrace>;
  if (typeof id !== "string" || (!/^[0-9a-f]{16}:[1-9][0-9]{0,14}$/.test(id) && !isWireTraceId(id)) ||
      typeof sentAtMs !== "number" || !Number.isFinite(sentAtMs) || sentAtMs < 0 ||
      !Number.isSafeInteger(packet.tick) || packet.tick < 0 ||
      !Number.isSafeInteger(packet.inputEpoch) || packet.inputEpoch < 0) return undefined;
  return { traceId: id, tick: packet.tick, inputEpoch: packet.inputEpoch, sentAtMs };
}

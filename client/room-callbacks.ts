interface RoomCallbackSource {
  onMessage<T>(type: string, callback: (data: T) => void): unknown;
  onLeave(callback: (code: number, reason?: string) => void): unknown;
  onDrop?(callback: (code: number, reason?: string) => void): unknown;
  onError(callback: (code: number, message?: string) => void): unknown;
}

/** Keep retained SDK listeners harmless after leaving or replacing a room. */
export function currentRoomCallbacks(
  source: RoomCallbackSource,
  isCurrent: () => boolean,
) {
  // The SDK announces a transport drop just before the final leave. A dropped
  // room can only finish leaving. Only a new authenticated room may resume.
  let dropped = false;
  const guard =
    <Args extends unknown[]>(callback: (...args: Args) => void) =>
    (...args: Args) => {
      if (!dropped && isCurrent()) callback(...args);
    };
  return {
    get dropped() { return dropped; },
    onMessage<T>(type: string, callback: (data: T) => void) {
      return source.onMessage(type, guard(callback));
    },
    onLeave(callback: (code: number, reason?: string) => void) {
      return source.onLeave((code, reason) => {
        if (isCurrent()) callback(code, reason);
      });
    },
    onDrop(callback: (code: number, reason?: string) => void) {
      return source.onDrop?.(guard((code: number, reason?: string) => {
        dropped = true;
        callback(code, reason);
      }));
    },
    onError(callback: (code: number, message?: string) => void) {
      return source.onError(guard(callback));
    },
  };
}

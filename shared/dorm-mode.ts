// Client and server must select the same world. A query parameter must
// never change collision geometry or the authoritative door catalogue.
export const DORM_COPIES_ENABLED =
  (import.meta.env?.VITE_DORM_COPIES ??
    (typeof process === "undefined" ? undefined : process.env.VITE_DORM_COPIES)) === "1";

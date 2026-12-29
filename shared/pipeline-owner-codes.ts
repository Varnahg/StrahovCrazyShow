// Append only. Recorded sessions may predate the optional cockpit categories.
export const OWNER = Object.freeze({
  unknown: 0,
  farGrass: 1,
  otherGrass: 2,
  timber: 3,
  glass: 4,
  litGlass: 5,
  otherMaterial: 6,
  cockpitTrim: 7,
  instruments: 8,
} as const);

// 4360 produced bursts of 17, 24 and 36 requests in a single engine frame.
// The probe and the two projections must either keep the whole list or omit it.
export const MAX_OWNERS = 48;

export function validOwnerList(value: unknown, sync: number | null): value is number[] {
  if (!Array.isArray(value) || value.length !== sync || sync < 1 || sync > MAX_OWNERS) return false;
  for (let i = 0; i < sync; i++) {
    const code = value[i];
    if (!Object.hasOwn(value, i) || !Number.isSafeInteger(code) ||
        code < OWNER.unknown || code > OWNER.instruments) return false;
  }
  return true;
}

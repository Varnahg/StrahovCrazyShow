/** Babylon 9.30 copies the GPU texture's channel order into this owned
 * readback. All image checks and PNG diagnostics use canonical RGBA8 bytes. */
export function canonicalRgba8(bytes, format) {
  if (!(bytes instanceof Uint8Array || bytes instanceof Uint8ClampedArray) || bytes.length % 4)
    throw Error("Invalid 8-bit canvas readback");
  if (format === "rgba8unorm" || format === "rgba8unorm-srgb") return bytes;
  if (format !== "bgra8unorm" && format !== "bgra8unorm-srgb")
    throw Error("Unsupported canvas channel format: " + format);
  for (let i = 0; i < bytes.length; i += 4) {
    const blue = bytes[i];
    bytes[i] = bytes[i + 2];
    bytes[i + 2] = blue;
  }
  return bytes;
}

// Chrome may heavily throttle a background tab while compiling the WASM core.
// This happens only once per queue now, so a generous startup window is safer
// than abandoning a healthy module and forcing the user to reselect files.
export const MULTI_THREAD_STARTUP_TIMEOUT_MS = 120_000;
export const SINGLE_THREAD_STARTUP_TIMEOUT_MS = 180_000;

export function conversionCoreModes(crossOriginIsolatedAvailable: boolean, sharedArrayBufferAvailable: boolean) {
  return crossOriginIsolatedAvailable && sharedArrayBufferAvailable ? [true, false] as const : [false] as const;
}

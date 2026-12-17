const encoder = new TextEncoder();

export function normalizeInviteCode(value: unknown) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const code = value.toUpperCase().replace(/[\s-]/g, '');
  return /^REN[A-HJ-NP-Z2-9]{16}$/.test(code) ? code : null;
}

export function invitationConfigured(hash: string | undefined) {
  return Boolean(hash && /^[a-f0-9]{64}$/i.test(hash));
}

export async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function validInviteCode(value: unknown, expectedHash: string | undefined) {
  if (!invitationConfigured(expectedHash)) return false;
  const normalized = normalizeInviteCode(value);
  if (!normalized) return false;
  const actual = await sha256(normalized);
  const expected = expectedHash!.toLowerCase();
  // Both digests have a fixed length; do not short-circuit at a matching prefix.
  let difference = 0;
  for (let index = 0; index < 64; index += 1) difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}

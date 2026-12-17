export const MIN_PASSWORD_LENGTH = 15;
export const MAX_PASSWORD_LENGTH = 256;

export function normalizeEmail(value: string) { return value.trim().toLowerCase(); }

export function validateCredentials(email: string, password: string) {
  if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email)) return 'Введите корректный email.';
  if (password.length < MIN_PASSWORD_LENGTH) return `Пароль должен быть не короче ${MIN_PASSWORD_LENGTH} символов.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Пароль должен быть не длиннее ${MAX_PASSWORD_LENGTH} символов.`;
  return null;
}

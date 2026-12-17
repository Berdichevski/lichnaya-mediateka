export function profileInitial(displayName: string, email = ''): string {
  const name = (displayName.trim() || email.trim()).normalize('NFC');
  return Array.from(name)[0]?.toLocaleUpperCase('ru-RU') || '?';
}

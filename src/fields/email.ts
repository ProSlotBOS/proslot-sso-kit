/**
 * Whether a value is an email address someone could receive mail at: one "@", a name before it, a domain with a dot
 * after it, and no spaces. Use it before saving any address that is mailed or matched against accounts — a club
 * contact's address grants that person access to the club's teams, so a name typed into the field must not save.
 */
const EMAIL = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[a-z]{2,}$/i;

export function isValidEmail(value: string | null | undefined): boolean {
  const v = String(value ?? '').trim();
  if (!v || v.length > 254) return false;
  if (!EMAIL.test(v)) return false;
  const [local, domain] = v.split('@');
  if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return domain.split('.').every((part) => part.length > 0 && !part.startsWith('-') && !part.endsWith('-'));
}

/** The address as it should be stored: trimmed and lower-cased. */
export function normalizeEmail(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase();
}

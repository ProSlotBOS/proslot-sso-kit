/**
 * US phone numbers, typed and shown in one shape: (516) 458-0660.
 *
 * Stored values are a mix of 5164580660, 516-458-0660, (516) 458-0660 and +15164580660; the API strips non-digits
 * wherever a number is used, so every form keeps storing what it stored before. These helpers only shape what a
 * person sees and types, plus explicit converters for the forms that store digits or E.164.
 *
 * A number that is not a US ten-digit number (another country, an extension) is left as the person wrote it: a
 * number shown wrong is worse than one shown as entered.
 */

/** The digits of a US number, without a leading country code 1. Null when the value is not US-shaped. */
function usDigits(value: string): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  // Letters mean an extension or a note ("516-458-0660 ext 2"), which the person keeps.
  if (/[a-z]/i.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) {
    // "+1..." is US; another country's code (+44, +52...) is not ours to reshape.
    if (!digits.startsWith('1')) return digits ? null : '';
    return digits.slice(1);
  }
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits;
}

/**
 * Shapes a phone number while it is being typed or pasted: "5" -> "(5", "516" -> "(516", "5164" -> "(516) 4",
 * "5164580" -> "(516) 458-0", "5164580660" -> "(516) 458-0660". Never ends in ")", " " or "-", so backspace at the
 * end always removes a digit. Pastes of "+1 516.458.0660" or "1-516-458-0660" come out as "(516) 458-0660".
 * Anything that is not a US number (more than ten digits, another country code, letters) is returned untouched.
 */
export function formatPhoneInput(value: string | null | undefined): string {
  const raw = String(value ?? '');
  const digits = usDigits(raw);
  if (digits === null || digits.length > 10) return raw;
  if (!digits) return '';
  if (digits.length <= 3) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/** A stored number as a person reads it: "(516) 458-0660". Not a complete US number? Returned as stored. */
export function formatPhoneDisplay(value: string | null | undefined): string {
  const raw = String(value ?? '');
  const digits = usDigits(raw);
  if (digits === null || digits.length !== 10) return raw;
  return formatPhoneInput(digits);
}

/** The ten digits of a complete US number ("5164580660"), or "" when it is not one. */
export function phoneDigits(value: string | null | undefined): string {
  const digits = usDigits(String(value ?? ''));
  return digits && digits.length === 10 ? digits : '';
}

/** "+15164580660" for a complete US number, or "" when it is not one. */
export function phoneE164(value: string | null | undefined): string {
  const d = phoneDigits(value);
  return d ? `+1${d}` : '';
}

/** True for a complete US number; an empty value is not one (pair with `required` as the form needs). */
export function isCompletePhone(value: string | null | undefined): boolean {
  return phoneDigits(value) !== '';
}

export interface PhoneEdit {
  /** The value to show (and to hand the form). */
  value: string;
  /** Where the caret goes in `value`. */
  caret: number;
}

/**
 * The next state of a phone field after an edit. `previous` is what the field showed, `next` what the browser put
 * there and `caret` where the browser left the caret. Deleting only punctuation (")", " ", "-") also deletes the digit
 * in front of it (backspace) or after it (`forward`, the Delete key), so neither key sticks; the caret stays after
 * the same digit it followed.
 */
export function nextPhoneEdit(previous: string, next: string, caret: number = next.length, forward = false): PhoneEdit {
  const prev = String(previous ?? '');
  let text = String(next ?? '');
  let at = Math.max(0, Math.min(caret, text.length));
  const digitCount = (s: string) => s.replace(/\D/g, '').length;
  // Exactly one of our own punctuation characters was deleted at the caret (Backspace or Delete). A paste or autofill
  // over a selection is never this, even when it is shorter with the same digits: it is reformatted as it stands.
  const removedOnlyPunctuation = prev.startsWith('(') && prev.length === text.length + 1
    && prev.slice(0, at) + prev.slice(at + 1) === text && /\D/.test(prev[at]);
  if (removedOnlyPunctuation) {
    // Remove the digit nearest before the caret (backspace) or after it (forward delete), falling back to the other side.
    const before = () => { let i = at - 1; while (i >= 0 && !/\d/.test(text[i])) i--; return i; };
    const after = () => { let j = at; while (j < text.length && !/\d/.test(text[j])) j++; return j < text.length ? j : -1; };
    let k = forward ? after() : before();
    if (k < 0) k = forward ? before() : after();
    if (k >= 0) { text = text.slice(0, k) + text.slice(k + 1); if (k < at) at = k; }
  }
  const value = formatPhoneInput(text);
  if (value === text) return { value, caret: at };
  // Put the caret after the same number of digits it followed.
  const digitsBefore = digitCount(text.slice(0, at));
  if (digitsBefore === 0) return { value, caret: value.startsWith('(') && digitCount(value) > 0 ? 1 : 0 };
  let seen = 0;
  for (let k = 0; k < value.length; k++) {
    if (/\d/.test(value[k]) && ++seen === digitsBefore) return { value, caret: k + 1 };
  }
  return { value, caret: value.length };
}

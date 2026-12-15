/**
 * The contact fields every ProSlot form shares: a phone number formats as (516) 458-0660 while it is typed or pasted,
 * backspace never sticks on its punctuation, stored values in any shape display the same way, and an email field
 * refuses a person's name (a club contact's address grants access to that club's teams).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPhoneInput, formatPhoneDisplay, phoneDigits, phoneE164, isCompletePhone, nextPhoneEdit, isValidEmail, normalizeEmail,
} from '../dist/fields/index.js';
import * as root from '../dist/index.js';

/** Types each character at the end of the field, as a person would. */
function typeInto(text, start = '') {
  let shown = start;
  for (const ch of text) shown = nextPhoneEdit(shown, shown + ch, shown.length + 1).value;
  return shown;
}
/** Presses backspace with the caret at `caret` (default: the end). */
function backspace(shown, caret = shown.length) {
  return nextPhoneEdit(shown, shown.slice(0, caret - 1) + shown.slice(caret), caret - 1);
}

test('formats while typing, one digit at a time', () => {
  const steps = [];
  let shown = '';
  for (const ch of '5162421592') { shown = nextPhoneEdit(shown, shown + ch, shown.length + 1).value; steps.push(shown); }
  assert.deepEqual(steps, [
    '(5', '(51', '(516', '(516) 2', '(516) 24', '(516) 242', '(516) 242-1', '(516) 242-15', '(516) 242-159', '(516) 242-1592',
  ]);
});

test('pastes in any common shape come out the same', () => {
  for (const pasted of ['5162421592', '516-242-1592', '516.242.1592', '(516) 242-1592', '+1 516 242 1592', '+15162421592',
    '1-516-242-1592', '1 (516) 242-1592', '+1.516.242.1592', ' 516 242 1592 ']) {
    assert.equal(formatPhoneInput(pasted), '(516) 242-1592', pasted);
    assert.equal(nextPhoneEdit('', pasted, pasted.length).value, '(516) 242-1592', pasted);
  }
});

test('never leaves trailing punctuation, so backspace at the end always removes a digit', () => {
  let shown = typeInto('5162421592');
  const seen = [shown];
  while (shown) { shown = backspace(shown).value; seen.push(shown); }
  assert.deepEqual(seen, [
    '(516) 242-1592', '(516) 242-159', '(516) 242-15', '(516) 242-1', '(516) 242', '(516) 24', '(516) 2', '(516', '(51', '(5', '',
  ]);
  for (const s of seen) assert.doesNotMatch(s, /[)\s-]$/);
});

test('backspace right after ")" or "-" in the middle deletes the digit before it instead of sticking', () => {
  const full = '(516) 242-1592';
  // Caret just after ")" (index 5): the browser removes ")", the digit before it goes too.
  const a = backspace(full, 5);
  assert.equal(a.value, '(512) 421-592');
  assert.equal(a.caret, 3);
  // Caret just after "-" (index 10).
  const b = backspace(full, 10);
  assert.equal(b.value, '(516) 241-592');
  assert.equal(b.caret, 8);
  // Forward delete on ")" with the caret before it removes the digit after it.
  const c = nextPhoneEdit(full, '(516 242-1592', 4, true);
  assert.equal(c.value, '(516) 421-592');
});

test('pasting or autofilling a whole number over a formatted one keeps every digit', () => {
  // Select all of "(555) 123-4567" and paste "555-000-1111": shorter, same digit count, not a backspace.
  assert.equal(nextPhoneEdit('(555) 123-4567', '555-000-1111', 12).value, '(555) 000-1111');
  assert.equal(nextPhoneEdit('(555) 123-4567', '5550001111', 10).value, '(555) 000-1111');
  assert.equal(nextPhoneEdit('(555) 123-4567', '+1 555 000 1111', 15).value, '(555) 000-1111');
});

test('the caret stays after the digit it followed when the shape changes', () => {
  // Typing "9" between "516" and "242" (caret after "516" -> index 4 in "(516) 242-1592" is ")").
  const e = nextPhoneEdit('(516) 242-159', '(5169) 242-159', 5);
  assert.equal(e.value, '(516) 924-2159');
  assert.equal(e.value[e.caret - 1], '9');
});

test('numbers that are not US ten-digit numbers stay as written', () => {
  assert.equal(formatPhoneInput('+44 20 7946 0958'), '+44 20 7946 0958');
  assert.equal(formatPhoneInput('516-458-0660 ext 2'), '516-458-0660 ext 2');
  assert.equal(formatPhoneInput('51645806601234'), '51645806601234');
  assert.equal(formatPhoneDisplay('516458'), '516458');
  assert.equal(formatPhoneDisplay(''), '');
  assert.equal(formatPhoneDisplay(null), '');
});

test('stored values in every shape display the same way', () => {
  for (const stored of ['5164580660', '516-458-0660', '+15164580660', '(516) 458-0660', '15164580660']) {
    assert.equal(formatPhoneDisplay(stored), '(516) 458-0660', stored);
  }
});

test('converters for forms that store digits or E.164', () => {
  assert.equal(phoneDigits('(516) 458-0660'), '5164580660');
  assert.equal(phoneE164('(516) 458-0660'), '+15164580660');
  assert.equal(phoneE164('+1 516 458 0660'), '+15164580660');
  assert.equal(phoneDigits('(516) 458'), '');
  assert.equal(phoneE164('+44 20 7946 0958'), '');
  assert.equal(isCompletePhone('(516) 458-0660'), true);
  assert.equal(isCompletePhone('(516) 458'), false);
});

test('email: a real address passes, a person\'s name or a half address does not', () => {
  for (const ok of ['hheroes10@aol.com', 'Coach.Smith+ecyb@gmail.com', 'a@b.co', 'x@mail.club.org']) assert.equal(isValidEmail(ok), true, ok);
  for (const bad of ['Christian Byrnes', '', '   ', 'christian', 'christian@', '@aol.com', 'chris@aol', 'chris byrnes@aol.com',
    'chris@@aol.com', 'chris@aol..com', '.chris@aol.com', 'chris@-aol.com', null, undefined]) assert.equal(isValidEmail(bad), false, String(bad));
  assert.equal(normalizeEmail('  HHeroes10@AOL.com '), 'hheroes10@aol.com');
});

test('the package root exports the same fields, including the input', () => {
  assert.equal(root.formatPhoneInput, formatPhoneInput);
  assert.equal(root.isValidEmail, isValidEmail);
  assert.equal(typeof root.PhoneInput, 'object'); // forwardRef component
});

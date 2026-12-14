import { forwardRef, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, InputHTMLAttributes } from 'react';
import { formatPhoneInput, nextPhoneEdit, phoneDigits, phoneE164 } from './phone.js';

/** What the form receives: what it stored before. "formatted" is the default and stores what the person sees. */
export type PhoneValueFormat = 'formatted' | 'digits' | 'e164';

export interface PhoneInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'defaultValue'> {
  /** The stored value, in any shape (digits, +1..., formatted). It is shown formatted. */
  value: string | null | undefined;
  /**
   * Called with the value to store, in `valueFormat`, and the change event. In "digits" and "e164" a number still
   * being typed (or a non-US number) is passed as the person typed it, so nothing they enter is lost.
   */
  onChange: (value: string, event: ChangeEvent<HTMLInputElement>) => void;
  valueFormat?: PhoneValueFormat;
}

function toStored(shown: string, format: PhoneValueFormat): string {
  if (format === 'formatted') return shown;
  const complete = format === 'digits' ? phoneDigits(shown) : phoneE164(shown);
  return complete || shown;
}

/**
 * A phone field that formats as the person types: (516) 458-0660. Pastes of "+1 516.458.0660" come out the same;
 * backspace never sticks on ")" or "-". Every other input prop (className, style, id, name, required...) passes through,
 * so it takes a site's own styling.
 */
export const PhoneInput = forwardRef<HTMLInputElement, PhoneInputProps>(function PhoneInput(
  { value, onChange, valueFormat = 'formatted', placeholder = '(555) 555-5555', autoComplete = 'tel', inputMode = 'tel', ...rest },
  forwardedRef,
) {
  const inner = useRef<HTMLInputElement | null>(null);
  const caret = useRef<number | null>(null);
  const [shown, setShown] = useState(() => formatPhoneInput(value ?? ''));
  const lastStored = useRef(value ?? '');

  // A value set from outside (a record loaded, a form reset) replaces what is shown.
  if ((value ?? '') !== lastStored.current) {
    lastStored.current = value ?? '';
    setShown(formatPhoneInput(value ?? ''));
  }

  useLayoutEffect(() => {
    const el = inner.current;
    if (el && caret.current != null && document.activeElement === el) {
      el.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  });

  const setRef = useCallback((el: HTMLInputElement | null) => {
    inner.current = el;
    if (typeof forwardedRef === 'function') forwardedRef(el);
    else if (forwardedRef) forwardedRef.current = el;
  }, [forwardedRef]);

  return (
    <input
      {...rest}
      ref={setRef}
      type="tel"
      inputMode={inputMode}
      autoComplete={autoComplete}
      placeholder={placeholder}
      value={shown}
      onChange={(e) => {
        const forward = (e.nativeEvent as InputEvent | undefined)?.inputType === 'deleteContentForward';
        const edit = nextPhoneEdit(shown, e.target.value, e.target.selectionStart ?? e.target.value.length, forward);
        caret.current = edit.caret;
        setShown(edit.value);
        const stored = toStored(edit.value, valueFormat);
        lastStored.current = stored;
        onChange(stored, e);
      }}
    />
  );
});

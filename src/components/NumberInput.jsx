import { useState } from 'react';
import { toNumberText } from '../numberText';

// A number box that also works with an Arabic keyboard. (type="number" silently
// drops Arabic digits.) onChange receives the cleaned string.
export function NumberInput({ value, onChange, className = 'input', ...props }) {
  const [bad, setBad] = useState(false);
  return (
    <>
      <input
        {...props} className={className} type="text" inputMode="decimal" value={value ?? ''}
        onChange={(e) => {
          const text = toNumberText(e.target.value);
          setBad(text === null);
          if (text !== null) onChange(text);
        }}
      />
      {bad && <small role="alert" style={{ color: 'var(--red)' }}>اكتب رقم بس، من غير فواصل أو حروف</small>}
    </>
  );
}

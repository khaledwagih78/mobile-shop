// Turns what was typed into a plain non-negative number string.
// Accepts Arabic (٠-٩) and Persian (۰-۹) digits and the Arabic decimal mark.
// Returns null when it is not a number, so callers never save a silent zero.
export function toNumberText(raw) {
  const text = String(raw ?? '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .trim();
  return /^\d*\.?\d*$/.test(text) ? text : null;
}

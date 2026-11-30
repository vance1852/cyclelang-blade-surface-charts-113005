// Exact rational helpers.  Annotation positions ("1/3", "2/3") are never
// converted to floating point, so a mirrored mark can be compared exactly with
// the original one, and a device read can be proven to hit the same point.

function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function fraction(num, den = 1) {
  if (!Number.isInteger(num) || !Number.isInteger(den) || den === 0) {
    throw new Error('invalid fraction');
  }
  if (den < 0) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den);
  return Object.freeze({ num: num / g, den: den / g });
}

export function parseFraction(text) {
  if (typeof text !== 'string' || text.length === 0) throw new Error('empty fraction');
  let match = /^([+-]?\d+)\/(\d+)$/.exec(text);
  if (match) return fraction(Number(match[1]), Number(match[2]));
  match = /^([+-]?)(\d*)\.(\d+)$/.exec(text);
  if (match) {
    const whole = match[2] === '' ? 0 : Number(match[2]);
    const digits = match[3];
    const sign = match[1] === '-' ? -1 : 1;
    const scale = 10 ** digits.length;
    return fraction(sign * (whole * scale + Number(digits)), scale);
  }
  match = /^[+-]?\d+$/.exec(text);
  if (match) return fraction(Number(text), 1);
  throw new Error(`invalid fraction: ${text}`);
}

export function formatFraction(value) {
  return `${value.num}/${value.den}`;
}

export function complement(value) {
  return fraction(value.den - value.num, value.den);
}

export function sameFraction(a, b) {
  return a.num * b.den === b.num * a.den;
}

export function isUnitInterval(value) {
  return value.num >= 0 && value.den > 0 && value.num <= value.den;
}

export function floorDivide(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator < 0n && numerator % denominator !== 0n
    ? quotient - 1n
    : quotient;
}

export function decimalRatio(value: number): {
  numerator: bigint;
  denominator: bigint;
} {
  const [coefficient = '', exponentText = '0'] = value
    .toString()
    .toLowerCase()
    .split('e');
  const [whole = '', fraction = ''] = coefficient.split('.');
  const scale = fraction.length - Number(exponentText);
  const digits = BigInt(`${whole}${fraction}`);
  return scale >= 0
    ? { numerator: digits, denominator: 10n ** BigInt(scale) }
    : { numerator: digits * 10n ** BigInt(-scale), denominator: 1n };
}

export function calculateTax(subtotal: bigint, rate: number): bigint {
  const { numerator, denominator } = decimalRatio(rate);
  return floorDivide(subtotal * numerator, denominator);
}

export function apiFloatTaxFloor(subtotal: bigint, rate: number): bigint {
  if (rate === 0 || subtotal === 0n) return 0n;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, rate);
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  const mantissa =
    (bits & ((1n << 52n) - 1n)) + (exponentBits === 0 ? 0n : 1n << 52n);
  const exponent = exponentBits === 0 ? -1074 : exponentBits - 1023 - 52;
  let magnitude = (subtotal < 0n ? -subtotal : subtotal) * mantissa;
  const discardedBits = magnitude.toString(2).length - 53;
  if (discardedBits > 0) {
    const shift = BigInt(discardedBits);
    const quantum = 1n << shift;
    let significant = magnitude / quantum;
    const remainder = magnitude % quantum;
    if (
      remainder * 2n > quantum ||
      (remainder * 2n === quantum && significant % 2n !== 0n)
    )
      significant += 1n;
    magnitude = significant * quantum;
  }
  const signed = subtotal < 0n ? -magnitude : magnitude;
  return exponent >= 0
    ? signed * (1n << BigInt(exponent))
    : floorDivide(signed, 1n << BigInt(-exponent));
}

export const isSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);
export const isSafeBigInt = (value: bigint): boolean =>
  value >= BigInt(Number.MIN_SAFE_INTEGER) &&
  value <= BigInt(Number.MAX_SAFE_INTEGER);

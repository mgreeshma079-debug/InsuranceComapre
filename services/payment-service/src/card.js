// Card helpers. PAN/CVV never leave this module except as last4 + brand.
export function luhnValid(number) {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let d = Number(number[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return number.length >= 12 && sum % 10 === 0;
}

export function brandOf(number) {
  if (/^4/.test(number)) return 'visa';
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'mastercard';
  if (/^(60|65|81|82|508)/.test(number)) return 'rupay';
  if (/^3[47]/.test(number)) return 'amex';
  return 'unknown';
}

export function expiryValid(mmYY, now = new Date()) {
  const m = /^(0[1-9]|1[0-2])\/(\d{2})$/.exec(mmYY);
  if (!m) return false;
  const month = Number(m[1]);
  const year = 2000 + Number(m[2]);
  return year > now.getFullYear() || (year === now.getFullYear() && month >= now.getMonth() + 1);
}

/** Mock acquirer. Test cards: ...0002 => declined, everything else valid => captured. */
export async function chargeCard({ number, amount }) {
  if (number.endsWith('0002')) return { ok: false, reason: 'card_declined' };
  return { ok: true, reference: `acq_${Date.now().toString(36)}`, amount };
}

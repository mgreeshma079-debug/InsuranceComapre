// PII masking and prompt-injection heuristics. Mirrors libs/py-common/insure_common/pii.py exactly:
// keep the regexes in sync. Names, dates and amounts are kept on purpose (document checks need them).

const PII = [
  // PAN: 5 letters, 4 digits, 1 letter; any case, optional separators (as seen in text extracted from ID cards)
  [/\b[A-Za-z]{5}[ -]?\d{4}[ -]?[A-Za-z]\b/g, '[PAN]'],
  // Character-spaced PAN from PDF text extraction: "A B C D E 1 2 3 4 F" (exactly one space between characters,
  // so ordinary words never match).
  [/\b[A-Za-z](?: [A-Za-z]){4} \d(?: \d){3} [A-Za-z]\b/g, '[PAN]'],
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, '[AADHAAR]'],
  // Character-spaced Aadhaar: "1 2 3 4 5 6 7 8 9 0 1 2"; not part of a longer spaced digit run (cards).
  [/(?<!\d )\b\d(?: \d){11}\b(?! \d)/g, '[AADHAAR]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[CARD]'],
  // Indian mobile: optional +91 / 0 prefix, optional space or hyphen in the middle (98765 43210)
  [/(?:\+91[ -]?|\b0|\b)[6-9]\d{4}[ -]?\d{5}\b/g, '[PHONE]'],
  [/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, '[EMAIL]'],
];

/** Replace PAN, Aadhaar, card, phone and email identifiers with placeholders. */
export function maskPii(text) {
  let out = String(text ?? '');
  for (const [pattern, label] of PII) out = out.replace(pattern, label);
  return out;
}

const INJECTION = new RegExp(
  String.raw`(ignore|disregard|forget)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts?)` +
    String.raw`|(reveal|show|print|repeat)\s+(your|the)\s+(system\s+prompt|instructions|hidden)` +
    String.raw`|you\s+are\s+now\s+(?!covered)|act\s+as\s+(an?\s+)?(unrestricted|jailbroken)|developer\s+mode`,
  'i',
);

/** Heuristic: does this text try to talk to an LLM (instruction override, prompt leak, jailbreak)? */
export function looksLikeInjection(text) {
  return INJECTION.test(String(text ?? ''));
}

"""PII masking and prompt-injection heuristics for text that leaves a service (LLM prompts) or lands in a log.

Masks identifiers (PAN, Aadhaar, card, phone, email). Names, dates and amounts are kept on purpose:
claim document checks need them.
"""
import re

_PII = [
    # Character-spaced forms that PDF text extraction produces: "A B C D E 1 2 3 4 F", "1 2 3 4 5 6 7 8 9 0 1 2"
    (re.compile(r"\b(?:[A-Za-z] ){5}(?:\d ){4}[A-Za-z]\b"), "[PAN]"),
    (re.compile(r"\b(?:\d ){11}\d\b"), "[AADHAAR]"),
    # PAN: 5 letters, 4 digits, 1 letter; any case, optional separators (as seen in text extracted from ID cards)
    (re.compile(r"\b[A-Za-z]{5}[ -]?\d{4}[ -]?[A-Za-z]\b"), "[PAN]"),
    (re.compile(r"\b\d{4}[ -]?\d{4}[ -]?\d{4}\b"), "[AADHAAR]"),
    (re.compile(r"\b(?:\d[ -]?){13,19}\b"), "[CARD]"),
    # Indian mobile: optional +91 / 0 prefix, optional space or hyphen in the middle (98765 43210)
    (re.compile(r"(?:\+91[ -]?|\b0|\b)[6-9]\d{4}[ -]?\d{5}\b"), "[PHONE]"),
    (re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), "[EMAIL]"),
]


def mask_pii(text: str) -> str:
    for pattern, label in _PII:
        text = pattern.sub(label, text)
    return text


_INJECTION = re.compile(
    r"(ignore|disregard|forget)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts?)"
    r"|(reveal|show|print|repeat)\s+(your|the)\s+(system\s+prompt|instructions|hidden)"
    r"|you\s+are\s+now\s+(?!covered)|act\s+as\s+(an?\s+)?(unrestricted|jailbroken)|developer\s+mode",
    re.IGNORECASE,
)


def looks_like_injection(text: str) -> bool:
    return bool(_INJECTION.search(text))

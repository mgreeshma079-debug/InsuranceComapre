"""Text utilities: section-aware chunking, PII masking, prompt-injection heuristics, money guard."""
import re

MAX_CHUNK_CHARS = 2400  # ~600 tokens
OVERLAP_CHARS = 300

# ---- chunking -----------------------------------------------------------------------------------
_HEADING = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")


def parse_front_matter(raw: str) -> tuple[dict, str]:
    """Optional '---' header with key: value lines (used by the bundled corpus files)."""
    meta: dict = {}
    text = raw.replace("\r\n", "\n")
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        if end != -1:
            for line in text[4:end].splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip()
            text = text[end + 4:].lstrip("\n")
    return meta, text


def _split_long(body: str) -> list[str]:
    if len(body) <= MAX_CHUNK_CHARS:
        return [body]
    paras = [p.strip() for p in re.split(r"\n\s*\n", body) if p.strip()]
    pieces, cur = [], ""
    for p in paras:
        while len(p) > MAX_CHUNK_CHARS:  # a single giant paragraph: hard split on sentence-ish boundary
            cut = p.rfind(". ", 0, MAX_CHUNK_CHARS)
            cut = cut + 1 if cut > MAX_CHUNK_CHARS // 2 else MAX_CHUNK_CHARS
            if cur:
                pieces.append(cur)
                cur = ""
            pieces.append(p[:cut].strip())
            p = p[cut:].strip()
        if cur and len(cur) + len(p) + 2 > MAX_CHUNK_CHARS:
            pieces.append(cur)
            cur = cur[-OVERLAP_CHARS:].split(" ", 1)[-1] + "\n\n" + p  # carry a little context forward
        else:
            cur = f"{cur}\n\n{p}" if cur else p
    if cur:
        pieces.append(cur)
    return pieces


def chunk_document(text: str) -> list[dict]:
    """Split on markdown headings so each chunk maps to a policy section; long sections are split with overlap."""
    sections: list[tuple[str, list[str]]] = []
    path: list[str] = []
    current: list[str] = []
    title = "Overview"
    for line in text.replace("\r\n", "\n").split("\n"):
        m = _HEADING.match(line)
        if m:
            if any(s.strip() for s in current):
                sections.append((title, current))
            level = len(m.group(1))
            path = path[: level - 1] + [m.group(2).strip()]
            title = " › ".join(path)
            current = []
        else:
            current.append(line)
    if any(s.strip() for s in current):
        sections.append((title, current))

    chunks = []
    for section, lines in sections:
        body = "\n".join(lines).strip()
        for piece in _split_long(body):
            if len(piece) >= 20:
                chunks.append({"section": section, "text": piece})
    return chunks


# ---- PII masking --------------------------------------------------------------------------------
_PII = [
    (re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b"), "[PAN]"),
    (re.compile(r"\b\d{4}[ -]?\d{4}[ -]?\d{4}\b"), "[AADHAAR]"),
    (re.compile(r"\b(?:\d[ -]?){13,19}\b"), "[CARD]"),
    (re.compile(r"(?:\+91[ -]?)?\b[6-9]\d{9}\b"), "[PHONE]"),
    (re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), "[EMAIL]"),
]


def mask_pii(text: str) -> str:
    for pattern, label in _PII:
        text = pattern.sub(label, text)
    return text


# ---- prompt-injection heuristic -----------------------------------------------------------------
_INJECTION = re.compile(
    r"(ignore|disregard|forget)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions|rules|prompts?)"
    r"|(reveal|show|print|repeat)\s+(your|the)\s+(system\s+prompt|instructions|hidden)"
    r"|you\s+are\s+now\s+(?!covered)|act\s+as\s+(an?\s+)?(unrestricted|jailbroken)|developer\s+mode",
    re.IGNORECASE,
)


def looks_like_injection(text: str) -> bool:
    return bool(_INJECTION.search(text))


# ---- money guard --------------------------------------------------------------------------------
_MONEY = re.compile(r"(?:₹|\bRs\.?|\bINR)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:lakh|lakhs|crore|cr|L)\b)?", re.IGNORECASE)
_NUM = re.compile(r"\d[\d,]*(?:\.\d+)?")


def _digits(s: str) -> str:
    m = _NUM.search(s)
    return m.group(0).replace(",", "") if m else ""


def guard_money(answer: str, context: str) -> tuple[str, int]:
    """Prices are server-authoritative: any currency amount not present in the sources is removed."""
    allowed = {n.replace(",", "") for n in _NUM.findall(context)}
    removed = 0

    def repl(m: re.Match) -> str:
        nonlocal removed
        if _digits(m.group(0)) in allowed:
            return m.group(0)
        removed += 1
        return "[amount not in policy documents]"

    return _MONEY.sub(repl, answer), removed


_CITE = re.compile(r"\[(\d{1,2}|P)\]")


def cited_ids(answer: str) -> list[str]:
    seen: list[str] = []
    for m in _CITE.finditer(answer):
        if m.group(1) not in seen:
            seen.append(m.group(1))
    return seen

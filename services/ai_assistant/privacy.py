"""Minimal outbound projections. Never load bank, credential, OCR or document bodies."""

import re


def mask_text(value, limit=2000):
    text = str(value or "")[:limit]
    text = re.sub(r"(?i)\b(?:sk-|sess-)[A-Za-z0-9_-]{8,}", "[credential removed]", text)
    text = re.sub(
        r"(?i)\b(?:password|api[_ -]?key|secret|authorization|token)\s*[:=]\s*\S+",
        "[credential removed]",
        text,
    )
    text = re.sub(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", "[email removed]", text)
    text = re.sub(
        r"(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)",
        lambda m: (
            m.group(0)
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", m.group(0))
            else "[number removed]"
        ),
        text,
    )
    # Prevent Markdown image/link exfiltration or unsafe HTML in generated output.
    text = re.sub(r"https?://\S+", "[link removed]", text)
    return "".join(c for c in text if c in "\n\t" or ord(c) >= 32)


def provider_projection(value):
    """Omit all user-authored record strings except typed values and safe references.

    Departments/vendors remain visible in local evidence, but are sent as opaque
    tokens. Free-form history reasons, notes, OCR and attachments are never read.
    """
    if isinstance(value, list):
        return [provider_projection(v) for v in value]
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            if key in {
                "department",
                "vendor",
                "record_reference",
                "event",
                "action",
            } and not isinstance(item, (dict, list)):
                # IDs/references alongside these labels still identify the source.
                result[key] = "[label available in local evidence]"
            elif key == "filters":
                result[key] = {
                    k: ("[user-selected department]" if k == "department" and v else v)
                    for k, v in item.items()
                }
            else:
                result[key] = provider_projection(item)
        return result
    return value

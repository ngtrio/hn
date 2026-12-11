from __future__ import annotations

from dataclasses import dataclass

from .extractor import clean_html_text
from .models import RawCommentNode

SKIP_TEXTS = {"[deleted]", "[dead]", "[flagged]"}


@dataclass
class FormattedComments:
    transcript: str
    ref_index: dict[int, RawCommentNode]
    total_count: int


def format_comment_tree(raw_roots: list[RawCommentNode], max_chars: int = 0) -> FormattedComments:
    """Clean HTML and number the full HN comment tree in native HN order without truncating individual comments."""
    lines: list[str] = []
    ref_index: dict[int, RawCommentNode] = {}
    total = 0

    def walk(node: RawCommentNode, depth: int) -> bool:
        nonlocal total
        text = clean_html_text(node.text)
        if not text or text.lower() in SKIP_TEXTS:
            return True
        ref = len(ref_index) + 1
        line = f"{'  ' * depth}[{ref}] (@{node.author}) {text}"
        if max_chars > 0 and total + len(line) + 1 > max_chars and lines:
            return False
        lines.append(line)
        total += len(line) + 1
        ref_index[ref] = RawCommentNode(id=node.id, author=node.author, created_at=node.created_at, text=text)
        for child in node.children:
            if not walk(child, depth + 1):
                return False
        return True

    for root in raw_roots:
        if not walk(root, 0):
            break

    return FormattedComments(transcript="\n".join(lines), ref_index=ref_index, total_count=len(ref_index))

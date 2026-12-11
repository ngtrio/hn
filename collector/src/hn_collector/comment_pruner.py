from __future__ import annotations

from dataclasses import dataclass

from .extractor import clean_html_text
from .models import RawCommentNode

MIN_COMMENT_CHARS = 25
MAX_ROOT_THREADS = 16
MAX_REPLIES_PER_ROOT = 3
MAX_SINGLE_COMMENT_CHARS = 700
MAX_TOTAL_CONTEXT_CHARS = 9_500


@dataclass
class PrunedComments:
    transcript: str
    ref_index: dict[int, RawCommentNode]
    kept_count: int


def _clean(node: RawCommentNode) -> RawCommentNode | None:
    text = clean_html_text(node.text)
    if len(text) < MIN_COMMENT_CHARS or text.lower() in {"[deleted]", "[dead]", "[flagged]"}:
        return None
    children = [c for ch in node.children if (c := _clean(ch)) is not None]
    return RawCommentNode(id=node.id, author=node.author, created_at=node.created_at, text=text, children=children)


def _desc(node: RawCommentNode) -> int:
    return sum(1 + _desc(c) for c in node.children)


def prune_comments(raw_roots: list[RawCommentNode]) -> PrunedComments:
    roots = [c for r in raw_roots if (c := _clean(r)) is not None]
    ranked = sorted(
        enumerate(roots),
        key=lambda t: _desc(t[1]) * 2.5 + min(len(t[1].text), 600) / 120.0 + max(0.0, 12.0 - t[0] * 0.6),
        reverse=True,
    )[:MAX_ROOT_THREADS]

    lines: list[str] = []
    ref_index: dict[int, RawCommentNode] = {}
    total = 0

    def add(node: RawCommentNode, indent: int) -> bool:
        nonlocal total
        ref = len(ref_index) + 1
        snippet = node.text if len(node.text) <= MAX_SINGLE_COMMENT_CHARS else node.text[:MAX_SINGLE_COMMENT_CHARS].rstrip() + "..."
        line = f"{'  ' * indent}[{ref}] (@{node.author}) {snippet}"
        if total + len(line) + 1 > MAX_TOTAL_CONTEXT_CHARS and lines:
            return False
        lines.append(line)
        total += len(line) + 1
        ref_index[ref] = node
        return True

    for _, root in ranked:
        if not add(root, 0):
            break
        replies = sorted(root.children, key=lambda c: _desc(c) * 2 + min(len(c.text), 400) / 100.0, reverse=True)[:MAX_REPLIES_PER_ROOT]
        for rep in replies:
            if not add(rep, 1):
                break
            if rep.children:
                add(max(rep.children, key=lambda c: min(len(c.text), 400)), 2)

    return PrunedComments(transcript="\n".join(lines), ref_index=ref_index, kept_count=len(ref_index))

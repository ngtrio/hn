from __future__ import annotations

from dataclasses import dataclass

from .extractor import clean_html_text
from .models import RawCommentNode

MIN_COMMENT_CHARS = 25
MAX_ROOT_THREADS = 16
MAX_REPLIES_PER_ROOT = 3
MAX_NESTED_REPLIES = 1
MAX_SINGLE_COMMENT_CHARS = 700
MAX_TOTAL_CONTEXT_CHARS = 9_500


@dataclass
class PrunedComments:
    transcript: str
    node_index: dict[str, RawCommentNode]
    kept_count: int


def _clean_node(node: RawCommentNode) -> RawCommentNode | None:
    cleaned = clean_html_text(node.text)
    if len(cleaned) < MIN_COMMENT_CHARS:
        return None
    if cleaned.lower() in {"[deleted]", "[dead]", "[flagged]"}:
        return None
    clean_children: list[RawCommentNode] = []
    for child in node.children:
        c = _clean_node(child)
        if c is not None:
            clean_children.append(c)
    return RawCommentNode(
        id=node.id,
        author=node.author,
        created_at=node.created_at,
        text=cleaned,
        children=clean_children,
    )


def _count_descendants(node: RawCommentNode) -> int:
    total = len(node.children)
    for child in node.children:
        total += _count_descendants(child)
    return total


def _score_root(node: RawCommentNode, rank_index: int) -> float:
    descendants = _count_descendants(node)
    length_score = min(len(node.text), 600) / 120.0
    rank_bonus = max(0.0, 12.0 - rank_index * 0.6)
    return descendants * 2.5 + length_score + rank_bonus


def _clip(text: str, limit: int = MAX_SINGLE_COMMENT_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + "..."


def prune_comments(raw_roots: list[RawCommentNode]) -> PrunedComments:
    """Filter noise and rank high-signal HN comment threads into a bounded LLM context."""
    cleaned_roots: list[RawCommentNode] = []
    for root in raw_roots:
        c = _clean_node(root)
        if c is not None:
            cleaned_roots.append(c)

    scored = [
        (_score_root(node, idx), idx, node)
        for idx, node in enumerate(cleaned_roots)
    ]
    scored.sort(key=lambda t: t[0], reverse=True)
    selected_roots = [node for _, _, node in scored[:MAX_ROOT_THREADS]]

    lines: list[str] = []
    node_index: dict[str, RawCommentNode] = {}
    total_chars = 0

    def add_line(node: RawCommentNode, indent: int) -> bool:
        nonlocal total_chars
        prefix = "  " * indent
        snippet = _clip(node.text)
        line = f"{prefix}[id={node.id} | @{node.author}] {snippet}"
        if total_chars + len(line) + 1 > MAX_TOTAL_CONTEXT_CHARS and lines:
            return False
        lines.append(line)
        total_chars += len(line) + 1
        node_index[node.id] = node
        return True

    for root in selected_roots:
        if not add_line(root, 0):
            break
        ranked_replies = sorted(
            root.children,
            key=lambda c: _count_descendants(c) * 2 + min(len(c.text), 400) / 100.0,
            reverse=True,
        )[:MAX_REPLIES_PER_ROOT]
        for reply in ranked_replies:
            if not add_line(reply, 1):
                break
            nested = sorted(
                reply.children,
                key=lambda c: min(len(c.text), 400),
                reverse=True,
            )[:MAX_NESTED_REPLIES]
            for sub in nested:
                if not add_line(sub, 2):
                    break

    return PrunedComments(
        transcript="\n".join(lines),
        node_index=node_index,
        kept_count=len(node_index),
    )

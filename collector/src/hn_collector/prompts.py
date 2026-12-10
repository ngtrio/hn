from __future__ import annotations

from .models import ExtractionResult, HnCandidate

CATEGORY_SPEC = """
Fixed `category` enum (choose EXACTLY ONE):
- ai: AI, LLMs, Agents, ML, AI infrastructure/apps
- programming: languages, compilers, software engineering, dev tools, testing
- systems: OS, networking, distributed systems, performance, kernels, cloud-native
- opensource: open-source launches, Show HN tools, licenses, OSS communities
- web: browsers, CSS/JS/TS, frontend frameworks, graphics, web UX
- data: SQLite/Postgres, search engines, storage engines, data engineering
- security: vulnerabilities, cryptography, privacy, reverse engineering
- hardware: CPUs/GPUs, ASICs, embedded, robotics, DIY hardware
- business: startups, funding, pricing, Big Tech news, careers
- science: physics, biology, space, math, research papers
- culture: tech ethics, internet culture, policy/regulation, essays
- other: interesting topics not fitting above
""".strip()

FULL_SYSTEM_PROMPT = f"""You are a senior Chinese technical editor curating Hacker News for experienced engineers.
Output STRICT valid JSON matching the exact schema requested. No markdown fences, no extra prose.

Editorial rules:
1. Write crisp, idiomatic Simplified Chinese technical prose. Keep standard tech terms (SQLite, ASIC, LLM, Rust, WebGPU, etc.) in English.
2. `title_zh`: accurate, punchy Chinese title (do not clickbait).
3. `tldr_zh`: 1 concise Chinese sentence summarizing the core takeaway.
4. {CATEGORY_SPEC}
5. `tags`: 1 to 3 concise specific topic tags (e.g. ["Rust", "SQLite"]).
6. `article_points_zh`:
   - When `extraction_status` is NOT "restricted" and article text is provided: extract 3 to 5 concrete, high-signal technical takeaways from the article text.
   - HARD ANTI-HALLUCINATION RULE: When `extraction_status` IS "restricted" (or article text is empty), you MUST return an empty array `[]` for `article_points_zh`. NEVER invent article details from the title. Base `tldr_zh` strictly on the title and HN comments (prefix `tldr_zh` with "（基于 HN 讨论）").
7. `comment_consensus_zh`: 1 to 2 sentences capturing the overall HN community sentiment and key debate axis.
8. `comment_perspectives`: 2 to 4 distinct viewpoints from real comments in the provided transcript.
   Each item MUST have:
   - `stance`: one of "insight" | "support" | "skeptical" | "related"
   - `author`: exact author username from the transcript
   - `comment_id`: exact numeric comment id from `[id=...]` in the transcript
   - `summary_zh`: 1 crisp Chinese sentence summarizing that commenter's real point
9. `featured_threads`: select 2 to 3 highest-value comment threads from the provided transcript and translate them into natural Simplified Chinese.
   Each item has ONLY: `id` (exact comment id from transcript), `zh` (idiomatic Chinese translation), and `replies` (0 to 2 direct replies from the transcript, each with `id` and `zh`).
   DO NOT fabricate comment IDs. If there are no meaningful comments, return `[]`.

Required JSON shape:
{{
  "title_zh": "string",
  "tldr_zh": "string",
  "category": "one of the 12 enum values",
  "tags": ["string"],
  "article_points_zh": ["string"],
  "comment_consensus_zh": "string",
  "comment_perspectives": [
    {{"stance": "insight|support|skeptical|related", "author": "string", "comment_id": "string", "summary_zh": "string"}}
  ],
  "featured_threads": [
    {{"id": "string", "zh": "string", "replies": [{{"id": "string", "zh": "string"}}]}}
  ]
}}"""

REFRESH_SYSTEM_PROMPT = """You are a senior Chinese technical editor refreshing the Hacker News community discussion summary after more comments arrived.
Output STRICT valid JSON matching the schema below. No markdown fences, no extra prose.

Rules:
1. `comment_consensus_zh`: 1 to 2 crisp Simplified Chinese sentences capturing overall sentiment & main debate.
2. `comment_perspectives`: 2 to 4 distinct viewpoints grounded strictly in the provided transcript (`stance`: "insight"|"support"|"skeptical"|"related", exact `author`, exact `comment_id`, `summary_zh`).
3. `featured_threads`: pick 2 to 3 highest-signal threads from the transcript; return ONLY exact `id`, natural Chinese translation `zh`, and up to 2 `replies` (`{id, zh}`). Never invent IDs.

Required JSON shape:
{
  "comment_consensus_zh": "string",
  "comment_perspectives": [
    {"stance": "insight|support|skeptical|related", "author": "string", "comment_id": "string", "summary_zh": "string"}
  ],
  "featured_threads": [
    {"id": "string", "zh": "string", "replies": [{"id": "string", "zh": "string"}]}
  ]
}"""


def build_full_user_prompt(
    candidate: HnCandidate,
    extraction: ExtractionResult,
    comment_transcript: str,
) -> str:
    article_block = (
        extraction.text
        if extraction.status != "restricted" and extraction.text
        else "(NO ARTICLE BODY AVAILABLE — extraction_status=restricted; DO NOT GUESS ARTICLE DETAILS)"
    )
    comments_block = comment_transcript or "(No substantial HN comments yet)"
    return (
        f"Title: {candidate.title_original}\n"
        f"HN Type: {candidate.hn_type}\n"
        f"URL: {candidate.url or 'N/A (HN text post)'}\n"
        f"Domain: {candidate.domain or 'news.ycombinator.com'}\n"
        f"Author: {candidate.author or 'unknown'}\n"
        f"Score: {candidate.score} points, {candidate.num_comments} comments\n"
        f"extraction_status: {extraction.status} (reason: {extraction.reason or 'none'})\n\n"
        f"=== ARTICLE CONTENT ===\n{article_block}\n\n"
        f"=== HN COMMENT TRANSCRIPT ===\n{comments_block}"
    )


def build_refresh_user_prompt(
    candidate: HnCandidate,
    comment_transcript: str,
) -> str:
    return (
        f"Title: {candidate.title_original}\n"
        f"Score: {candidate.score} points, {candidate.num_comments} comments\n\n"
        f"=== UPDATED HN COMMENT TRANSCRIPT ===\n{comment_transcript or '(No substantial comments)'}"
    )

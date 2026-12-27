# HN Reader

A Chinese Hacker News reader with AI-generated article summaries and community discussion digests.

Live: [hn.ngtrio.com](https://hn.ngtrio.com)

## Features

- **Two-pane reading**: Browse stories on the left and read structured Chinese digests on the right, with keyboard shortcuts (`j`/`k`, `o`, `c`, `u`, `t`).
- **Article & discussion synthesis**: Summarizes full articles alongside community consensus and topic-grouped comment threads with original English text.
- **On-demand full comment translation (`/admin`)**: Trigger full comment-tree translation for any HN post via `/admin` (or silently from the reading pane once authenticated) and tune collection thresholds online.
- **Filtering**: Filter by category, Show HN / Ask HN, tags, and unread status.
- **Feeds**: Subscribe via [Atom (`/feed.xml`)](https://hn.ngtrio.com/feed.xml) or [JSON Feed (`/feed.json`)](https://hn.ngtrio.com/feed.json) (supports `?type=`, `?cat=`, `?tag=`).

## Local Setup

### Web

```bash
cd web
cp .dev.vars.example .dev.vars
pnpm install
pnpm db:migrate:local
pnpm dev
```

### Collector

```bash
cd collector
cp .env.example .env
uv sync
uv run hn-collector --dry-run --limit 5
uv run hn-collector --limit 5
# Target a single HN story (by ID or URL) and translate its entire comment tree:
uv run hn-collector --item-id 42501234 --full-comments
```

### Worker Secrets for `/admin` Instant Trigger

Configure these Cloudflare Worker secrets with `cf` so `/admin` (and the silent reader trigger button) can dispatch GitHub Actions immediately:

```bash
cf workers secrets update ADMIN_TOKEN --worker hn --type secret_text --text "<your-admin-token>"
cf workers secrets update GITHUB_DISPATCH_TOKEN --worker hn --type secret_text --text "<github_pat_...>"
```

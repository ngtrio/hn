# HN Reader

A Chinese Hacker News reader with AI-generated article summaries and community discussion digests.

Live: [hn.ngtrio.com](https://hn.ngtrio.com)

## Features

- **Two-pane reading**: Browse stories on the left and read structured Chinese digests on the right, with keyboard shortcuts (`j`/`k`, `o`, `c`, `b`, `m`, `/`).
- **Article & discussion synthesis**: Summarizes full articles alongside community consensus, distinct viewpoints, and translated comment threads with an original English toggle.
- **Filtering & search**: Filter by category, Show HN / Ask HN, unread / bookmarks, and full-text search.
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
```

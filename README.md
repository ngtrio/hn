# HN 深度电讯 (HN Deep Feed)

面向中文技术读者的 **Hacker News AI 深度快读站**：后台定时采集入榜 HN 帖子与真实评论树，抽取原文并调用 OpenAI-Compatible LLM 生成精简 8 字段中文导读与社区正反交锋；前台基于 **TanStack Start + Cloudflare Workers + D1 (SQLite + FTS5)** 提供零延迟双栏阅读、全文检索与 Atom / JSON Feed 订阅。

- 架构与 Schema 设计：[docs/architecture-and-schema.md](docs/architecture-and-schema.md)
- 竞品调研参考：[docs/buzzing-cc-research.md](docs/buzzing-cc-research.md)
- UI 定版原型归档：分支 `prototype/ui-c2c-exploration`

---

## 目录结构

```text
feed/
├── web/                  # TanStack Start + Cloudflare Workers + D1 前台与内部 API
├── collector/            # Python 3.12 (uv) HN 采集、分层正文抽取与 LLM 合成器
├── .github/workflows/    # GitHub Actions 每 20 分钟增量同步任务
└── docs/                 # 架构、Schema 与竞品调研文档
```

---

## 本地快速启动与联调

### 1. 启动 Web 前台与本地 D1（无需 Cloudflare 账号）

```bash
cd web
cp .dev.vars.example .dev.vars
pnpm install
pnpm db:migrate:local
pnpm dev
```

打开 `http://localhost:4173` 查看主阅读台，以及：
- `/post/<id>`：单篇独立永久链接（带 OG/SEO 元数据）
- `/stats`：同步任务与 LLM 成本监控页
- `/feed.xml`：Atom 1.0 订阅源（支持 `?type=` / `?cat=` / `?tag=`）
- `/feed.json`：JSON Feed v1.1（兼容 Buzzing 扩展字段）

### 2. 运行 Python 采集器

```bash
cd collector
cp .env.example .env      # 填入 OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL
uv sync

# 仅测试真实 HN 发现 + 原文抽取 + 评论裁剪（无需 LLM Key 与 Worker）
uv run hn-collector --dry-run --limit 5

# 完整跑通采集 -> LLM 合成 -> 写入本地 D1
uv run hn-collector --limit 5
```

运行单元测试：

```bash
uv --directory collector run pytest -v
```

---

## 生产部署（Cloudflare Workers + GitHub Actions）

1. 在 Cloudflare 创建 D1 数据库并把 `database_id` 填回 `web/wrangler.jsonc`：
   ```bash
   cd web
   pnpm exec wrangler d1 create hn-feed-db
   pnpm db:migrate:remote
   pnpm exec wrangler secret put INGEST_API_TOKEN
   pnpm deploy
   ```
2. 在 GitHub 仓库配置 Secrets / Variables（见 [docs/architecture-and-schema.md](docs/architecture-and-schema.md#71-环境变量清单)）：
   - Secrets：`INGEST_API_URL`、`INGEST_API_TOKEN`、`OPENAI_API_KEY`
   - Variables：`OPENAI_BASE_URL`、`OPENAI_MODEL`、`MAX_LLM_CALLS_PER_RUN`、`MAX_LLM_CALLS_PER_DAY`
3. `.github/workflows/sync-hn.yml` 将每 20 分钟自动运行增量同步，也可在 Actions 页面手动触发（支持传 `limit` 与 `dry_run`）。

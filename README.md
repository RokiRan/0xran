# 0xran.com

冉再兴（Roki Ran）的个人站点：博客 + 项目展示。Astro 5 静态输出，中英双语。文章支持浏览量统计、匿名点赞与评论（后端走 Vercel Functions + Supabase）。

**线上**：https://0xran.com

## 技术栈

- [Astro 5](https://astro.build/) — 静态站点生成 + Content Collections
- [Tailwind CSS 4](https://tailwindcss.com/)（`@tailwindcss/vite`）+ 少量手写 CSS（`src/styles/global.css`）
- Shiki 代码高亮（Astro 内置，默认主题）
- `@astrojs/rss` — 双语 RSS
- `@vercel/analytics` — 访问统计
- 互动功能：Vercel Functions（`api/`）+ Supabase Postgres（浏览量、匿名点赞、评论、回复）
- 包管理：pnpm

## 常用命令

```bash
pnpm install      # 安装依赖
pnpm dev          # 开发服务器（默认 :4321）
pnpm build        # 产出到 dist/
pnpm preview      # 本地预览构建产物
```

## 目录结构

```
api/
└── interactions.js        # Vercel Function：浏览量 / 点赞 / 评论 / 回复 / 限流
supabase/
└── migrations/            # 数据库结构与函数（按文件名顺序应用）
src/
├── content.config.ts      # blog / projects 两个 collection 的 schema
├── content/
│   ├── blog/{zh,en}/      # 博客文章，双语同名文件
│   └── projects/{zh,en}/  # 项目条目，双语同名文件
├── pages/[lang]/          # 所有页面按语言参数化（zh / en）
│   ├── index.astro        # 首页（含"正在做的东西"项目卡片）
│   ├── blog/              # 博客列表 + 详情
│   ├── projects/          # 项目列表 + 详情
│   ├── now.astro          # "此刻"页
│   └── rss.xml.ts         # 双语 RSS
├── i18n/                  # ui.ts 文案（zh/en）+ utils.ts 路由工具
├── layouts/ components/   # BaseLayout、PostCard、ProjectCard 等
└── styles/global.css      # 设计令牌 + 排版样式
```

## 写一篇文章

在 `src/content/blog/zh/` 和 `src/content/blog/en/` 各放一个**同名** `.md`：

```markdown
---
title: 标题
description: 一句话摘要（用于列表和 meta）
date: 2026-07-22
tags:
  - engineering
kind: 随笔        # zh 用中文分类名，en 用 Essay / Notes 等
---

正文……
```

构建时按 `date` 排序、自动进入列表 / 首页"最近的文字" / RSS，无需改代码。

## 加一个项目

1. 在 `src/content/projects/{zh,en}/` 各放一个同名 `.md`：

```markdown
---
title: OneShell
description: 一句话描述
repo: https://github.com/RokiRan/OneShell   # 没有就写 null
demo: null
tags:
  - engineering
year: 2026
status: shipped        # wip（进行中）/ shipped（已发布）/ archived（已归档）
---
```

2. **必须**把 slug 加进白名单才会出现在首页和 `/projects` 列表——两处都要改：
   - `src/pages/[lang]/index.astro` 的 `projectOrder`
   - `src/pages/[lang]/projects/index.astro` 的 `projectOrder`

   数组顺序即展示顺序。漏掉这一步项目详情页仍会生成，但列表页会静默不显示。
3. 同步更新 `src/i18n/ui.ts` 里写死的 `home.featured.meta` 计数（`2 of 2` / `2 / 2`）。

## 浏览量、点赞与评论

- 浏览量组件：`src/components/PostViews.astro`。文章打开后通过 `POST /api/interactions` 的 `view` action 原子递增并显示次数；中英文文章按相同 slug 合并统计，本地开发环境不计数。
- 浏览量是带基础限流的 PV，不是独立访客数：每个 IP 对每篇文章每 10 分钟最多记录 10 次；加载失败时隐藏计数，不影响正文。
- 前端互动组件：`src/components/PostInteractions.astro`，由 `src/pages/[lang]/blog/[slug].astro` 引入。中英文文章共享同一套点赞与评论（按 slug 聚合）。
- 接口：`api/interactions.js`（Vercel Function）。`GET` 读取点赞数与评论，`POST` 记录浏览量、切换点赞或发表评论。
- 数据库：Supabase 项目 `ranzaixing-blog`，表 `blog_post_views`、`blog_post_likes`、`blog_comments`、`blog_rate_limits`，函数 `blog_increment_post_view`、`blog_toggle_like`、`blog_hit_rate_limit`。
- 安全：匿名角色没有任何表策略，数据库只允许服务端密钥访问；前端只暴露同源 `/api/interactions`；写入前校验同源、长度与链接数量，另有蜜罐字段与基于 IP 加盐哈希的限流（点赞 10 分钟 40 次，评论 10 分钟 5 条）。
- 评论按纯文本渲染，不解析 HTML；只支持一级回复。隐藏垃圾评论：把 `blog_comments.status` 改为 `hidden`。
- 环境变量：`SUPABASE_URL`、`SUPABASE_SECRET_KEY`、`INTERACTION_IP_SALT`。本地放 `.env.local`（不入库），Vercel 已在 Production / Preview / Development 全部配置。
- 部署：先在 Supabase SQL Editor 执行新增的 migration，再部署 Vercel；缺少浏览量迁移时计数会自动隐藏。
- 本地冒烟测试：`node --env-file=.env.local tests/interactions.smoke.js`，使用独立测试 slug，不污染真实文章。

## 约定与坑

- **双语同名**：`zh/foo.md` 与 `en/foo.md` 配对存在，`[slug].astro` 按 `id` 的语言段路由。
- **代码块样式**：正文容器是 `.article-body`（博客）与 `.prose`（项目），两套都有 `pre` 样式；新增正文容器时记得补 `pre`，否则 Shiki 代码块会全宽裸奔。
- **域名**：`astro.config.mjs` 的 `site` 是 RSS / sitemap 绝对链接的唯一来源。
- **主题**：暗色由 `<html data-theme>` 驱动（`global.css` 顶部），不跟随 `prefers-color-scheme`。

## License

代码 MIT；`src/content/` 下的文字内容版权归作者所有。

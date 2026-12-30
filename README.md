# 卡盒 · flashcards

给 WhaleLife 用的本地错题本与间隔复习：按牌组收卡片，到期后可以自己复习，也可以在聊天里让鱼按到期顺序抽问、记录表现、安排下次复习。

它不写核心记忆，不改人格，也不联网。

## 功能

- **牌组**：按主题分组（单词、错题、知识点等），支持新建、改名、说明和删除；至少保留一个牌组。
- **卡片**：正面问题、背面答案、标签和备注；同一张卡片可以随时修改、暂停或删除。
- **间隔复习**：四档评分 `again / hard / good / easy`，按类似 SM-2 的节奏安排下次到期时间：
  - `again`：约 10 分钟后再来，熟练度下降
  - `hard`：较短间隔
  - `good`：正常间隔
  - `easy`：更长间隔
  - 新卡首次 `good` 1 天、第二次 `good` 3 天；之后按熟练度系数拉长，最长 3650 天。
- **复习统计**：总卡片、当前到期、今日已复习、连续复习天数。
- **模型工具**（由鱼按对话需要调用，不写死触发词或固定话术）：
  - `flashcards_decks`：看牌组与复习统计。
  - `flashcards_due`：按到期顺序取卡片，只返回正面，适合直接抽问。
  - `flashcards_show`：看某张卡片的完整答案、备注和进度。
  - `flashcards_add`：收一张新卡片；可按牌组名放，不存在会自动建牌组。
  - `flashcards_search`：按关键词或牌组找卡片。
  - `flashcards_grade`：记录一次复习表现并安排下次到期。
  - `flashcards_update`：改内容、换牌组或暂停/恢复卡片。
  - `flashcards_delete`：删除卡片，必须明确确认并传 `confirm: true`。
- **控制台页面**：`/plugins/flashcards/`，支持手机宽度；可复习、加卡片、搜索筛选、编辑、管理牌组、导入导出 JSON。

## 数据与安全

- 数据只保存在本插件 `data/flashcards.json`，最多 50 个牌组、5000 张卡片。
- 单张卡片：正面最多 1000 字，背面最多 6000 字，备注最多 2000 字，最多 10 个标签、单个标签最多 24 字。
- 页面用户输入全部通过 DOM `textContent` 写入，不使用 `innerHTML`，不访问 `window.parent`；关键写接口只接受 `POST` 并校验请求体大小。
- 不保存账号密码、Cookie 或 API 密钥，不向外部服务发送卡片内容。

## 安装

要求 WhaleLife 提供 `tools` 与 `web` 插件服务（`plugin.yaml` 中 `depends: [tools, web]`）。

从源码手动使用时，将本目录放入 WhaleLife 的 `plugins/flashcards/`，在控制台插件管理中启用即可。发布包为 `.wlpkg.gz`。

## 开发与测试

需要 Node.js 24 或更新版本。测试只依赖 Node 内置 `node:test`：

```sh
node --test tests/model.test.ts
```

## 目录

```
plugin.yaml             插件清单
index.ts               入口，导出 apply(ctx)
lib/model.ts            牌组/卡片模型、间隔调度、统计、导入导出与并发控制
lib/tools.ts            八个模型工具
lib/web.ts              页面与本地 API
ui/                     控制台页面（index.html / app.js / app.css）
tests/model.test.ts     单元测试
```

## 授权

AGPL-3.0-only，附加条款见 `LICENSE-ADDITIONAL`。本插件无第三方运行时依赖。
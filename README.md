<h1 align="center">Image Workbench</h1>

<p align="center">对 ChatGPT 官网图片生成、图片编辑、多图组图编辑能力的逆向整理与封装：<strong>OpenAI 兼容图片 API</strong> + <strong>号池管理</strong> + <strong>多模式图片工作台（画廊 / Agent 对话 / 无限画布）</strong>，支持 Docker 自托管部署。</p>

> [!WARNING]
> 免责声明：
>
> 本项目涉及对 ChatGPT 官网文本生成、图片生成与图片编辑等相关接口的逆向研究，仅供个人学习、技术研究与非商业性技术交流使用。
>
> - 严禁将本项目用于任何商业用途、盈利性使用、批量操作、自动化滥用或规模化调用。
> - 严禁将本项目用于破坏市场秩序、恶意竞争、套利倒卖、二次售卖相关服务，以及任何违反 OpenAI 服务条款或当地法律法规的行为。
> - 严禁将本项目用于生成、传播或协助生成违法、暴力、色情、未成年人相关内容，或用于诈骗、欺诈、骚扰等非法或不当用途。
> - 使用者应自行承担全部风险，包括但不限于账号被限制、临时封禁或永久封禁以及因违规使用等所导致的法律责任。
> - 使用本项目即视为你已充分理解并同意本免责声明全部内容；如因滥用、违规或违法使用造成任何后果，均由使用者自行承担。
> - 本项目基于对 ChatGPT 官网相关能力的逆向研究实现，存在账号受限、临时封禁或永久封禁的风险。请勿使用你自己的重要账号、常用账号或高价值账号进行测试。

## 多模式图片工作台

Web 面板内置三种工作模式，覆盖不同的生图与编辑场景：

| 模式 | 说明 |
|:---|:---|
| **画廊模式** | 批量发起生成任务，图片会话历史本地保存，支持回看、删除、清空、懒加载与滚动位置记忆，针对大量图片场景做了性能优化 |
| **Agent 对话模式** | 对话式生图：像聊天一样描述需求，模型自动触发绘图与搜索，支持多轮迭代修改，模型选择、思考力度可调 |
| **无限画布模式** | 画布上自由摆放与连接图片节点，生成结果可拖拽重用为参考图，支持提示词 `@` 引用画布内图片、笔迹标注与可编辑文件历史 |

另有可独立部署的图片工作台前端（[`playground/`](./playground)）。

## 快速开始

### Docker（从当前检出的源码构建）

需要近期版本的 Docker Compose v2（配置已用 v2.40.3 验证）。先将 `REVIEWED_COMMIT` 设为已审阅且包含此构建入口的标签或提交，再运行：

```bash
git clone https://github.com/yu7777777777/image-workbench.git
cd image-workbench
# 检出包含 Dockerfile.source 的已审阅版本（REVIEWED_COMMIT 为预先选定的提交或标签）。
git checkout --detach "${REVIEWED_COMMIT:?请先设置已审阅的提交}" &&
  test -f Dockerfile.source &&
  { if [ ! -e config.json ] && [ ! -L config.json ]; then cp -n config.example.json config.json; fi; }
```

确认以上命令成功后，检查现有 `config.json`，首次安装时设置自己的随机 `auth-key`；不要覆盖已有配置和数据。再启动：

```bash
test -f Dockerfile.source && docker compose config --quiet && docker compose up -d --build
```

- 面板：`http://127.0.0.1:3000`，API：`http://127.0.0.1:3000/v1`。
- 默认只监听本机回环地址；不会拉取上游应用的 `:latest` 镜像。
- `Dockerfile.source` 使用固定摘要的构建基础镜像和锁定的 Python、前端依赖。需要访问相应的镜像仓库和锁文件指定的包源。
- 配置与数据仍位于 `./config.json`、`./data`。升级前先备份；首次切换前确认旧容器已释放端口 3000。
- 此源码镜像不启用后台账号巡检、内嵌账号池或代理构建开关。面板的画廊、Agent 和画布入口打开同源独立工作台，不向工作台传递或导入网站登录凭据。独立工作台保留本地查看与编辑；不承诺原嵌入版的共享模型、服务商设置或创意条目直传等功能。可选的本机管理员官方生图试验见 [演示说明](OFFICIAL-IMAGE-DEMO.md)，默认关闭。
- 独立工作台沿用浏览器本地存储；共享电脑请使用不同的浏览器配置文件。源码部署不等于离线运行，首次启动的分词器和用户主动配置的外部服务仍可能需要网络。
- 原有 `Dockerfile`、`docker-compose.local.yml` 和以下替代配置仍是单独的既有路径，不是上述从源码构建的入口。

### WARP / FlareSolverr 稳定代理部署

如果图片链路经常遇到 Cloudflare 拦截，可以启用附带的 WARP + Privoxy + FlareSolverr 方案：

```bash
cp .env.example .env
docker compose -f docker-compose.warp.yml up -d --build
```

该 compose 会启动：

- `warp-proxy`：提供 WARP SOCKS5 出口。
- `privoxy`：把 WARP SOCKS5 转成 HTTP 代理。
- `flaresolverr`：刷新 Cloudflare clearance。
- `init-config`：幂等写入 `proxy_runtime` 默认配置。
- `app`：启动主服务。

默认只让上游 OpenAI / ChatGPT 请求走稳定代理，账号邮箱、CPA 等辅助链路不会被强制接管。账号自身配置的代理优先级最高，其次是稳定代理运行时，再其次是显式代理和旧版全局代理。

可在 `.env` 中调整端口和代理运行时参数，也可在后台设置页的「稳定代理运行时」面板手动保存、测试代理和测试 clearance。

### 本地开发

启动后端：

```bash
git clone https://github.com/yu7777777777/image-workbench.git
cd image-workbench
uv sync
uv run main.py
```

启动前端：

```bash
cd web
bun install
bun run dev
```

### 存储后端配置

支持通过环境变量 `STORAGE_BACKEND` 切换存储方式：

- `json` - 本地 JSON 文件（默认）
- `sqlite` - 本地 SQLite 数据库
- `postgres` - 外部 PostgreSQL（需配置 `DATABASE_URL`）

示例：使用 PostgreSQL

```yaml
environment:
  - STORAGE_BACKEND=postgres
  - DATABASE_URL=postgresql://user:password@host:5432/dbname
```

## 功能

### API 兼容能力

- 兼容 `POST /v1/images/generations` 图片生成接口
- 兼容 `POST /v1/images/edits` 图片编辑接口
- 兼容面向图片场景的 `POST /v1/chat/completions`
- 兼容面向图片场景的 `POST /v1/responses`
- `GET /v1/models` 返回 `gpt-image-2`、`codex-gpt-image-2`、`auto`、`gpt-5` 系列等模型
- 支持通过 `n` 返回多张生成结果
- 支持生成可编辑 PSD 文件
- 支持 Codex 画图接口逆向，仅 `Plus` / `Team` / `Pro` 订阅可用，模型别名为 `codex-gpt-image-2`；同一账号可同时拥有官网与 Codex 两份生图额度

### 号池管理功能

- 自动刷新账号邮箱、类型、额度和恢复时间（异步进度追踪）
- 轮询可用账号执行图片生成与图片编辑
- 遇到 Token 失效类错误时自动剔除无效 Token
- 定时检查限流账号并自动刷新
- 支持密码重新登录恢复异常账号，刷新后可自动重登
- 支持网页端配置全局 HTTP / HTTPS / SOCKS5 / SOCKS5H 代理
- 支持 WARP / FlareSolverr 稳定代理运行时
- 支持搜索、筛选、批量刷新、导出、手动编辑和清理账号
- 支持四种导入方式：本地 CPA JSON 文件导入、远程 CPA 服务器导入、`sub2api` 服务器导入、`access_token` 导入

## API

所有 AI 接口都需要请求头：

```http
Authorization: Bearer <auth-key>
```

<details>
<summary><code>GET /v1/models</code></summary>
<br>

返回当前暴露的图片模型列表。

```bash
curl http://localhost:3000/v1/models \
  -H "Authorization: Bearer <auth-key>"
```
</details>

<details>
<summary><code>POST /v1/images/generations</code></summary>
<br>

OpenAI 兼容图片生成接口，用于文生图。

```bash
curl http://localhost:3000/v1/images/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <auth-key>" \
  -d '{
    "model": "gpt-image-2",
    "prompt": "一只漂浮在太空里的猫",
    "n": 1,
    "response_format": "b64_json"
  }'
```

<details>
<summary>字段说明</summary>
<br>

| 字段                | 说明                                                 |
|:------------------|:---------------------------------------------------|
| `model`           | 图片模型，当前可用值以 `/v1/models` 返回结果为准，推荐使用 `gpt-image-2` |
| `prompt`          | 图片生成提示词                                            |
| `n`               | 生成数量，当前后端限制为 `1-4`                                 |
| `response_format` | 当前请求模型中包含该字段，默认值为 `b64_json`                       |

<br>
</details>
</details>

<details>
<summary><code>POST /v1/images/edits</code></summary>
<br>

OpenAI 兼容图片编辑接口，可上传图片文件，也可按官方 JSON 格式传入图片链接并生成编辑结果。

```bash
curl http://localhost:3000/v1/images/edits \
  -H "Authorization: Bearer <auth-key>" \
  -F "model=gpt-image-2" \
  -F "prompt=把这张图改成赛博朋克夜景风格" \
  -F "n=1" \
  -F "image=@./input.png"
```

也可以直接传图片 URL：

```bash
curl http://localhost:3000/v1/images/edits \
  -H "Authorization: Bearer <auth-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-image-2",
    "prompt": "把这张图改成赛博朋克夜景风格",
    "images": [
      {"image_url": "https://example.com/input.png"}
    ]
  }'
```

<details>
<summary>字段说明</summary>
<br>

| 字段          | 说明                                            |
|:------------|:----------------------------------------------|
| `model`     | 图片模型， `gpt-image-2`                           |
| `prompt`    | 图片编辑提示词                                       |
| `n`         | 生成数量，当前后端限制为 `1-4`                            |
| `image`     | 需要编辑的图片文件，使用 multipart/form-data 上传           |
| `images`    | JSON 图片引用数组，支持 `{"image_url": "https://..."}` |
| `image_url` | 表单模式下也可直接传图片链接，支持重复字段传多张图                     |

<br>
</details>
</details>

<details>
<summary><code>POST /v1/chat/completions</code></summary>
<br>

面向文本、网页搜索与图片场景的 Chat Completions 兼容接口，不是完整通用聊天代理。

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <auth-key>" \
  -d '{
    "model": "gpt-image-2",
    "messages": [
      {
        "role": "user",
        "content": "生成一张雨夜东京街头的赛博朋克猫"
      }
    ],
    "n": 1
  }'
```

<details>
<summary>字段说明</summary>
<br>

| 字段                   | 说明                                                                           |
|:---------------------|:-----------------------------------------------------------------------------|
| `model`              | 文本、搜索或图片模型；搜索模型会触发网页搜索兼容逻辑                                                   |
| `messages`           | 消息数组，支持文本、搜索和图片请求内容                                                          |
| `n`                  | 图片生成数量，按当前实现解析为图片数量                                                          |
| `stream`             | 文本、搜索和图片场景均支持，仍在测试                                                           |
| `tools`              | 文本场景支持 `web_search` / `web_search_preview` / `web_search_preview_2025_03_11` |
| `web_search_options` | 传入时会触发网页搜索兼容逻辑                                                               |

<br>
</details>
</details>

<details>
<summary><code>POST /v1/responses</code></summary>
<br>

面向文本、网页搜索和图片生成工具调用的 Responses API 兼容接口，不是完整通用 Responses API 代理。

```bash
curl http://localhost:3000/v1/responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <auth-key>" \
  -d '{
    "model": "gpt-5",
    "input": "生成一张未来感城市天际线图片",
    "tools": [
      {
        "type": "image_generation"
      }
    ]
  }'
```

<details>
<summary>字段说明</summary>
<br>

| 字段       | 说明                                                                                      |
|:---------|:----------------------------------------------------------------------------------------|
| `model`  | 响应中会回显该模型字段，搜索和图片生成会走对应兼容逻辑                                                             |
| `input`  | 输入内容；搜索使用最后一条用户文本，图片生成需能解析出提示词                                                          |
| `tools`  | 支持 `image_generation`、`web_search`、`web_search_preview`、`web_search_preview_2025_03_11` |
| `stream` | 已实现，但仍在测试                                                                               |

<br>
</details>
</details>

## 致谢

本项目基于以下开源项目二次开发：

- [basketikun/chatgpt2api](https://github.com/basketikun/chatgpt2api) —— 后端 API 基线（注意：上游已于 2026-11 重写为 Go，本仓库保留并持续迭代 Python 线）
- [CookSleep/gpt_image_playground](https://github.com/CookSleep/gpt_image_playground) —— 独立图片工作台前端来源

## 许可证

[MIT](./LICENSE)

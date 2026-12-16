# 官方生图演示（实验候选，非默认部署）

这是原图片工作台之外的本机超级管理员实验，不是画廊、Agent 或画布的功能替换。原工作台仍可打开查看和编辑本地资料；本页单独提交文字请求、预览并下载一张 1024×1024 PNG，不修改原画廊历史。默认 Compose 不启用此功能，不读取官方密钥。

- 仅用户名／密码登录后签发的超级管理员会话可以访问；不接受原站点启动密钥、成员 API key、远程来源或跨域提交。
- 官方项目密钥应由管理员作为服务器运行时 secret 管理。可选叠加文件只接受受保护的宿主机文件路径；密钥文件必须位于源码和构建目录之外。不要把密钥放入浏览器、URL、环境构建参数、应用配置导出或 Git。
- 服务端只发往固定的官方 HTTPS 生图路径，不转发站内登录凭据、接受自定义目标、继承代理或跟随跳转，不自动重试。
- 每次明确提交最多一张，可能产生费用；短时重复提交会被限制。离线验证不用真实账号或密钥，也不调用模型服务。
- 生产或多人共享部署需要另行做授权、预算、运维和容器验收。本实验不改变原项目的第三方账号配置，不启用账号池。

参考：[OpenAI 密钥安全建议](https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety)、[官方生图接口](https://developers.openai.com/api/reference/resources/images/methods/generate)、[Docker Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)。

测试：在隔离的测试环境安装项目锁定依赖后，用合成站点设置运行 `python -m unittest test.test_official_images_demo`；再用同一 Python 测试环境执行 `node test/official_image_ui_mock.cjs`（`PYTHON` 可选指定此环境的解释器）。二者拦截官方 HTTPS 传输，使用内存 PNG 和临时文件。部署发布还需要独立验证实际 Docker 镜像构建和启动。


草稿验收：仅对本仓库指定草稿分支运行的 Actions 会从确切的 PR 提交构建源码镜像。构建需要下载固定基础镜像和锁定依赖；两个一次性测试容器不联网、不挂载宿主数据、不发布端口。普通镜像验证静态资源和默认禁用，另一个仅用于测试的镜像用固定合成 PNG 验证管理员流程。它不使用真实密钥，不部署，也不代表原嵌入版功能或真实服务商联调已通过。

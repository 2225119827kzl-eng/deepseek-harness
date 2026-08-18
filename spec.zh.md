# 文档提取能力规范

[English](spec.md) | 中文

## 范围

本规范为 DeepSeek Harness 定义了一项可选加入的文档提取能力。首个版本从本地 PDF 文件中提取文本与元数据，并从本地或抓取的 HTML 中提取正文。它不改变 `agent-loop`。

该能力由三个可独立替换的包组成：

| 包 | 角色 |
|---|---|
| `@deepseek-ai/dsh-document` | Service Definition：提供方注册表、执行期选择、请求／结果类型与 `DocumentError` |
| `@deepseek-ai/dsh-document-local` | Service Provider：确定性的本地 PDF.js 与 Mozilla Readability 提取 |
| `@deepseek-ai/dsh-tool-document` | Consumer：来源获取、面向模型的 schema、有界渲染、提示词引导与 UI 渲染意图 |

该服务注册为 `ctx.documents`，因为它持有一组动态的具名提取提供方。

## 来源归属

提取提供方从不打开路径或发起网络请求。`dsh-tool-document` 通过 `ctx.fs` 解析并读取本地文件（使用调用方 agent 的会话工作区），并通过 `ctx.web` 获取 URL。消费方将已授权的字节或解码后的 HTML 传给 `ctx.documents`。

这种拆分保留了文件系统沙箱、远程文件系统组合、web 提供方选择、取消与网络策略。提供方实现只有在归属的来源能力准入内容之后才会收到内容。

## 支持的输入

`document_extract` 恰好接受一个来源：

- `{ kind: "file", path }`，用于 PDF 或 HTML 文件；
- `{ kind: "url", url }`，用于 `ctx.web.fetch()` 返回的 HTML 响应。

文件消费方通过 `%PDF-` 签名或 `.pdf` 后缀识别 PDF，通过 `.html`／`.htm` 后缀或 HTML 文档前缀识别 HTML。不支持的文件以 `DOCUMENT_FORMAT_UNSUPPORTED` 失败。URL 提取只接受成功的 2xx `html` 抓取响应体。远程 PDF 延后支持，因为 `WebFetchBody` 不暴露二进制或 PDF 内容。

PDF 页选择使用可选的、从 1 开始的闭区间 `page_start` 与 `page_end`。省略边界时分别选择首页或末页。提供方以 `DOCUMENT_PAGE_RANGE_INVALID` 拒绝非正、倒置或超出范围的边界。HTML 拒绝页参数。`output` 选择 `markdown` 或 `text`，默认为 `markdown`；PDF 独立于该表示选择返回页文本。

## 服务约定

`DocumentRuntime.extract(request, signal?)` 选择一个支持 `request.kind` 的可用提供方。已配置的提供方必须已注册、可用且支持所请求的 kind。没有已配置的提供方时，必须恰好存在一个可用且支持该 kind 的提供方。选择从不依赖注册顺序。

提供方注册不可变的 id、廉价的本地 `available()` 检查、支持的 kind 检测以及感知中止的 `extract()` 实现。提供方注册受 effect 作用域约束，并拒绝重复的 id。

请求／结果映射表通过声明合并可扩展，因此后续的 Office 或 OCR 包无需改动提供方注册表即可添加 kind。面向模型的工具刻意保持为封闭的消费方，只暴露它能够获取、验证、渲染和快照的 kind。

## PDF 结果

PDF 结果包含文档页数、选定的闭区间页范围、可选的规范化元数据、有序的页记录、提取状态与截断标志。每条页记录保留其从 1 开始计数的页码。

`status: "extracted"` 表示至少一个选定的页产生了文本。`status: "ocr_required"` 表示每个选定的页都产生了空文本；结果仍携带元数据和页数。该状态并不声称文件是扫描件，只表示文本提取无法满足请求，需要一个支持 OCR 的提供方。

PDF 文本提取不执行嵌入的文档脚本。受密码保护的文档以 `DOCUMENT_PASSWORD_PROTECTED` 失败。其他解析失败会返回 `DOCUMENT_PARSE_FAILED`。提供方在文档加载前、页与页之间以及清理期间检查取消。

## HTML 结果

HTML 结果包含提取出的正文，以及可选的标题、署名行、站点名称、语言、摘要与规范 URL。Readability 选择文章正文。Markdown 输出只转换该正文，并针对最终 URL 或本地文件 URL 解析文档链接；text 输出使用 Readability 的文本内容。

解析器不执行脚本、不加载子资源、不渲染样式。它在构造 DOM 之前拒绝超过已配置 HTML 字符上限的输入。抓取响应体的上游截断在 `sourceTruncated` 中保持显式；提取预算导致的截断在 `truncated` 中保持显式。

## 限额与 spill

`dsh-tool-document` 在加载时验证以下部署设置：

| 配置 | 默认值 | 含义 |
|---|---:|---|
| `maxFileBytes` | 25,000,000 | 传给 `ctx.fs.readBytes()` 的完整本地文件字节上限 |
| `maxHtmlChars` | 2,000,000 | DOM 解析前解码 HTML 的字符上限 |
| `maxOutputBytes` | 200,000 | 完整面向模型结果的上限与提供方提取预算 |
| `timeoutMs` | 30,000 | 为超时策略声明的协作式工具调用超时 |

提取预算耗尽时，提供方停止提取 PDF 页，并在 UTF-8 边界处限制 HTML 内容长度。工具对完整的渲染结果应用相同的字节上限，包括元数据、页标签与截断说明。现有的 spill 策略可以用预览与定位信息替换超大的保留结果；文档包不会新增另一种存储机制。

## 模型与 UI 约定

该工具注册一个稳定的 `document_extract` schema 和一个提示词区块。规范结果是封闭的 `pdf | html` 联合类型，适用于 Native 与 Code Mode 调用方。失败使用结构化的 `DocumentError`、`FsError` 或 `WebError` 标识，而不是文本式的成功变体。

初始的 UI 意图是 `generic`。文件调用使用 `kind: "read"` 并在 `locations` 中包含文件路径；URL 调用使用 `kind: "fetch"` 且不携带文件位置。专门的文档卡片与页预览延后实现。

## 验证

单元测试锁定提供方注册与资源释放、已配置与自动选择、PDF 的元数据／页／范围／文本／OCR／密码／取消行为、HTML 的正文／元数据／链接／输出行为、精确与多字节边界、来源获取、schema、提示词文本、渲染与错误标识。

由 loader 驱动的示例组合挂载全部三个包，并使用真实的文件系统与 web seam。无密钥 ACP 快照演练真实的 HTML 检索与正文提取，并锁定模型可见的提示词、schema、工具调用、结构化结果与持久渲染输出。PDF 测试使用生成的确定性 fixture，不需要外部二进制程序。

## 延后的扩展

- 远程 PDF 需要一个被准入的 PDF／二进制 web 响应，而不是绕过 `ctx.web`。
- DOCX、PPTX 与 XLSX 在明确其选择与输出约定后，再添加文档 kind 与本地提供方解析器。
- OCR 增加一个提供方或显式的编排策略；`document-local` 绝不会启动隐式的模型或子进程回退。
- 表格结构、CSS 选择器提取、提供方支撑的提取 API、页图像、引用与专门的 Web UI 卡片留作独立的后续添加。

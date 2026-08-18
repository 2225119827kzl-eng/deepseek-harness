# Document Extraction Capability Specification

## Scope

This specification defines an opt-in document extraction capability for DeepSeek Harness. The first release extracts text and metadata from local PDF files and extracts the main article from local or fetched HTML. It does not change `agent-loop`.

The capability consists of three independently replaceable packages:

| Package | Role |
|---|---|
| `@deepseek-ai/dsh-document` | Service Definition: provider registry, execution-time selection, request/result types, and `DocumentError` |
| `@deepseek-ai/dsh-document-local` | Service Provider: deterministic local PDF.js and Mozilla Readability extraction |
| `@deepseek-ai/dsh-tool-document` | Consumer: source acquisition, model-facing schema, bounded rendering, prompt guidance, and UI render intent |

The service is registered as `ctx.documents` because it owns a dynamic set of named extraction providers.

## Source ownership

The extraction provider never opens paths or performs network requests. `dsh-tool-document` resolves and reads local files through `ctx.fs`, using the calling agent's session workspace, and retrieves URLs through `ctx.web`. The consumer passes the authorized bytes or decoded HTML to `ctx.documents`.

This split preserves filesystem sandboxing, remote filesystem composition, web provider selection, cancellation, and network policy. A provider implementation receives content only after the owning source capability has admitted it.

## Supported inputs

`document_extract` accepts exactly one source:

- `{ kind: "file", path }` for a PDF or HTML file;
- `{ kind: "url", url }` for an HTML response returned by `ctx.web.fetch()`.

The file consumer identifies PDF by the `%PDF-` signature or a `.pdf` suffix and HTML by an `.html`/`.htm` suffix or an HTML document prefix. Unsupported files fail with `DOCUMENT_FORMAT_UNSUPPORTED`. URL extraction accepts only a successful 2xx `html` fetch body. Remote PDF is deferred because `WebFetchBody` does not expose binary or PDF content.

PDF page selection uses optional 1-based inclusive `page_start` and `page_end`. Omitted bounds select the first or last page respectively. The provider rejects non-positive, reversed, or out-of-range bounds with `DOCUMENT_PAGE_RANGE_INVALID`. HTML rejects page arguments. `output` selects `markdown` or `text` and defaults to `markdown`; PDF returns page text independently of that presentation choice.

## Service contract

`DocumentRuntime.extract(request, signal?)` selects one usable provider that supports `request.kind`. A configured provider must be registered, usable, and support the requested kind. Without a configured provider, exactly one usable supporting provider must exist. Selection never depends on registration order.

Providers register an immutable id, a cheap local `available()` check, supported-kind detection, and an abort-aware `extract()` implementation. Provider registration is effect-scoped and rejects duplicate ids.

The request/result maps are declaration-merge extensible so later Office or OCR packages can add kinds without changing the provider registry. The model-facing tool remains a deliberate closed consumer and exposes only kinds it can acquire, validate, render, and snapshot.

## PDF result

A PDF result contains the document page count, selected inclusive page range, optional normalized metadata, ordered page records, extraction status, and a truncation flag. Each page record retains its 1-based page number.

`status: "extracted"` means at least one selected page yielded text. `status: "ocr_required"` means every selected page yielded empty text; the result still carries metadata and page count. This status does not claim that the file is scanned, only that text extraction cannot satisfy the request and an OCR-capable provider is required.

PDF parsing disables dynamic evaluation. Password-protected documents fail with `DOCUMENT_PASSWORD_PROTECTED`. Other parser failures become `DOCUMENT_PARSE_FAILED`. The provider checks cancellation before document load, between pages, and during cleanup.

## HTML result

An HTML result contains extracted main content plus optional title, byline, site name, language, excerpt, and canonical URL. Readability chooses the article body. Markdown output converts only that body and resolves document links against the final URL or local file URL; text output uses Readability's text content.

The parser does not execute scripts, load subresources, or render styles. It rejects inputs over the configured HTML character cap before constructing a DOM. A fetched body's upstream truncation remains explicit in `sourceTruncated`; extraction-budget truncation remains explicit in `truncated`.

## Bounds and spill

`dsh-tool-document` validates these deployment settings at load:

| Config | Default | Meaning |
|---|---:|---|
| `maxFileBytes` | 25,000,000 | Complete local-file byte ceiling passed to `ctx.fs.readBytes()` |
| `maxHtmlChars` | 2,000,000 | Decoded HTML character ceiling before DOM parsing |
| `maxOutputBytes` | 200,000 | Complete model-facing result ceiling and provider extraction budget |
| `timeoutMs` | 30,000 | Cooperative tool-call timeout declared for timeout policy |

The provider stops extracting PDF pages when the extraction budget is exhausted and bounds HTML content on a UTF-8 boundary. The tool applies the same byte ceiling to the complete rendered result, including metadata, page labels, and truncation guidance. The existing spill policy may replace an oversized retained result with a preview and locator; the document packages do not add another storage mechanism.

## Model and UI contract

The tool registers one stable `document_extract` schema and one prompt section. The canonical result is a closed `pdf | html` union suitable for Native and Code Mode callers. Failures use structured `DocumentError`, `FsError`, or `WebError` identities rather than prose success variants.

The initial UI intent is `generic`. File calls use `kind: "read"` and include the file path in `locations`; URL calls use `kind: "fetch"` and carry no file location. A dedicated document card and page preview are deferred.

## Verification

Unit coverage pins provider registration and disposal, configured and automatic selection, PDF metadata/page/range/text/OCR/password/cancellation behavior, HTML main-content/metadata/link/output behavior, exact and multibyte bounds, source acquisition, schemas, prompt text, rendering, and error identity.

A Loader-driven example composition mounts all three packages with the real filesystem and web seams. A keyless ACP snapshot exercises real HTML retrieval and main-content extraction, and pins the model-visible prompt, schema, tool call, structured result, and durable rendered output. PDF tests use generated deterministic fixtures and do not require an external binary.

## Deferred extensions

- Remote PDF requires an admitted PDF/binary web response rather than bypassing `ctx.web`.
- DOCX, PPTX, and XLSX add document kinds and local provider parsers after their selection and output contracts are specified.
- OCR adds a provider or explicit orchestration policy; `document-local` never starts an implicit model or subprocess fallback.
- Table structure, CSS selector extraction, provider-backed extraction APIs, page images, citations, and a dedicated Web UI card remain separate additions.

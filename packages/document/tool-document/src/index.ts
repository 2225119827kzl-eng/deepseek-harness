/**
 * Model-facing `document_extract` tool. It acquires files through `ctx.fs`, URLs through
 * `ctx.web`, delegates parsing to `ctx.documents`, and bounds the complete rendered result.
 * @module @deepseek-ai/dsh-tool-document
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DocumentError } from '@deepseek-ai/dsh-document'
import type { HtmlDocumentResult, PdfDocumentResult } from '@deepseek-ai/dsh-document'
import { FsError } from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-fs'
import { TextRetainer } from '@deepseek-ai/dsh-output-retention'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-web'

/** Default complete local-file ceiling. */
export const DEFAULT_DOCUMENT_MAX_FILE_BYTES = 25_000_000
/** Default decoded HTML ceiling before synchronous DOM parsing. */
export const DEFAULT_DOCUMENT_MAX_HTML_CHARS = 2_000_000
/** Default extraction and complete model-facing output ceiling. */
export const DEFAULT_DOCUMENT_MAX_OUTPUT_BYTES = 200_000
/** Default cooperative document tool timeout. */
export const DEFAULT_DOCUMENT_TIMEOUT_MS = 30_000

/** Deployment-owned source, output, and timeout limits. */
export interface Config {
  /** Complete local-file byte ceiling. */
  maxFileBytes?: number
  /** Decoded HTML character ceiling before DOM parsing. */
  maxHtmlChars?: number
  /** Extraction budget and complete rendered-result byte ceiling. */
  maxOutputBytes?: number
  /** Cooperative tool-call timeout budget in milliseconds. */
  timeoutMs?: number
}

export const Config: z<Config> = z.object({
  maxFileBytes: z.number().default(DEFAULT_DOCUMENT_MAX_FILE_BYTES),
  maxHtmlChars: z.number().default(DEFAULT_DOCUMENT_MAX_HTML_CHARS),
  maxOutputBytes: z.number().default(DEFAULT_DOCUMENT_MAX_OUTPUT_BYTES),
  timeoutMs: z.number().default(DEFAULT_DOCUMENT_TIMEOUT_MS),
})

type ResolvedConfig = Required<Config>

interface DocumentArgs {
  source:
    | { kind: 'file'; path: string }
    | { kind: 'url'; url: string }
  page_start?: number
  page_end?: number
  output?: 'markdown' | 'text'
}

interface PdfToolResult extends PdfDocumentResult {
  readonly source: string
}

interface HtmlToolResult extends HtmlDocumentResult {
  readonly source: string
}

/** Validate one positive integer config value. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`tool-document: ${name} must be a positive integer`)
  }
}

/** Validate schema-external source and page-range constraints. */
export function parseDocumentArgs(args: DocumentArgs): Required<Pick<DocumentArgs, 'source' | 'output'>> & Pick<DocumentArgs, 'page_start' | 'page_end'> {
  const value = args.source.kind === 'file' ? args.source.path : args.source.url
  const name = args.source.kind === 'file' ? 'path' : 'url'
  if (value.trim().length === 0) throw new Error(`${name} must be a non-empty string`)
  for (const [field, number] of [['page_start', args.page_start], ['page_end', args.page_end]] as const) {
    if (number !== undefined && (!Number.isInteger(number) || number < 1)) {
      throw new Error(`${field} must be a positive integer`)
    }
  }
  if (args.page_start !== undefined && args.page_end !== undefined && args.page_end < args.page_start) {
    throw new Error('page_end must be greater than or equal to page_start')
  }
  if (args.source.kind === 'url' && (args.page_start !== undefined || args.page_end !== undefined)) {
    throw new Error('page_start and page_end apply only to PDF files')
  }
  return {
    source: args.source,
    output: args.output ?? 'markdown',
    ...args.page_start === undefined ? {} : { page_start: args.page_start },
    ...args.page_end === undefined ? {} : { page_end: args.page_end },
  }
}

const encoder = new TextEncoder()

/** Cap a complete rendered result while reserving its recovery notice. */
function boundRendered(text: string, maxBytes: number): string {
  if (encoder.encode(text).length <= maxBytes) return text
  const notice = '\n\n(Content truncated. Narrow the PDF page range or source document for more.)'
  const noticeBytes = encoder.encode(notice).length
  if (noticeBytes >= maxBytes) {
    const retainer = new TextRetainer({ kind: 'head', maxBytes })
    retainer.push(notice)
    return retainer.finish().text
  }
  const retainer = new TextRetainer({ kind: 'head', maxBytes: maxBytes - noticeBytes })
  retainer.push(text)
  return `${retainer.finish().text}${notice}`
}

/** Render one PDF extraction as bounded model-facing text. */
export function formatPdfResult(value: PdfToolResult, maxBytes: number): string {
  const lines = [
    `Extracted PDF ${value.source}`,
    `Pages ${value.pageStart}-${value.pageEnd} of ${value.pageCount}`,
  ]
  if (value.metadata.title !== undefined) lines.push(`Title: ${value.metadata.title}`)
  if (value.metadata.author !== undefined) lines.push(`Author: ${value.metadata.author}`)
  if (value.status === 'ocr_required') {
    lines.push('', 'No extractable text was found in the selected pages. An OCR-capable provider is required.')
  } else {
    for (const page of value.pages) lines.push('', `## Page ${page.number}`, '', page.text)
  }
  if (value.truncated) lines.push('', '(Extraction truncated by the configured output budget. Narrow the page range for more.)')
  return boundRendered(lines.join('\n'), maxBytes)
}

/** Render one HTML extraction as bounded model-facing text. */
export function formatHtmlResult(value: HtmlToolResult, maxBytes: number): string {
  const lines = [`Extracted HTML ${value.source}`]
  if (value.title !== undefined) lines.push(`Title: ${value.title}`)
  if (value.byline !== undefined) lines.push(`Byline: ${value.byline}`)
  if (value.siteName !== undefined) lines.push(`Site: ${value.siteName}`)
  if (value.canonicalUrl !== undefined) lines.push(`Canonical URL: ${value.canonicalUrl}`)
  lines.push('', value.content)
  if (value.sourceTruncated) lines.push('', '(The fetched HTML source was truncated before extraction.)')
  if (value.truncated) lines.push('', '(Extracted content truncated by the configured output budget.)')
  return boundRendered(lines.join('\n'), maxBytes)
}

/** Identify admitted local file content without trusting the suffix alone. */
function detectFileKind(displayPath: string, bytes: Uint8Array): 'pdf' | 'html' {
  const lower = displayPath.toLowerCase()
  const signature = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 256))).trimStart().toLowerCase()
  if (lower.endsWith('.pdf') || signature.startsWith('%pdf-')) return 'pdf'
  if (lower.endsWith('.html') || lower.endsWith('.htm') || /^<(?:!doctype\s+html|html|head|body)\b/u.test(signature)) return 'html'
  throw new DocumentError(`unsupported document format for "${displayPath}"`, 'DOCUMENT_FORMAT_UNSUPPORTED')
}

/** Decode HTML as strict UTF-8 and apply the synchronous parser input cap. */
function decodeHtml(bytes: Uint8Array, maxHtmlChars: number): string {
  let html: string
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    throw new DocumentError('HTML file is not valid UTF-8', 'DOCUMENT_PARSE_FAILED', { cause: error })
  }
  if (html.length > maxHtmlChars) {
    throw new DocumentError(`HTML input exceeds the ${maxHtmlChars}-character limit`, 'DOCUMENT_INPUT_TOO_LARGE')
  }
  return html
}

/** Resolve, stat, and read one regular file through the active filesystem provider. */
async function readFileSource(ctx: Context, exec: ToolExecution, path: string, maxFileBytes: number): Promise<{
  source: string
  baseUrl: string
  bytes: Uint8Array
}> {
  const cwd = exec.agent?.session.header.cwd
  const target = await ctx.fs.resolve(path, { ...cwd === undefined ? {} : { cwd }, signal: exec.signal })
  const info = await ctx.fs.stat(target, exec.signal)
  if (info === undefined) {
    ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
    throw new FsError(`cannot extract "${target.displayPath}": not found`, 'FS_NOT_FOUND')
  }
  if (info.type !== 'file') {
    throw new FsError(`cannot extract "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
  }
  const bytes = await ctx.fs.readBytes(target, exec.signal, maxFileBytes)
  ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
  return { source: target.displayPath, baseUrl: ctx.fs.fileUrl(target), bytes }
}

/** Execute one validated source request through the document runtime. */
async function extractDocument(ctx: Context, exec: ToolExecution, args: DocumentArgs, config: ResolvedConfig): Promise<PdfToolResult | HtmlToolResult> {
  const input = parseDocumentArgs(args)
  if (input.source.kind === 'file') {
    const file = await readFileSource(ctx, exec, input.source.path, config.maxFileBytes)
    const kind = detectFileKind(file.source, file.bytes)
    if (kind === 'pdf') {
      const result = await ctx.documents.extract({
        kind: 'pdf',
        data: file.bytes,
        maxOutputBytes: config.maxOutputBytes,
        ...input.page_start === undefined && input.page_end === undefined
          ? {}
          : { pages: { ...input.page_start === undefined ? {} : { start: input.page_start }, ...input.page_end === undefined ? {} : { end: input.page_end } } },
      }, exec.signal)
      return { source: file.source, ...result }
    }
    const html = decodeHtml(file.bytes, config.maxHtmlChars)
    const result = await ctx.documents.extract({
      kind: 'html',
      html,
      output: input.output,
      maxOutputBytes: config.maxOutputBytes,
      sourceTruncated: false,
      baseUrl: file.baseUrl,
    }, exec.signal)
    return { source: file.source, ...result }
  }

  const fetched = await ctx.web.fetch({ url: input.source.url }, exec.signal)
  if (fetched.statusCode < 200 || fetched.statusCode >= 300) {
    throw new DocumentError(`cannot extract ${fetched.url}: HTTP ${fetched.statusCode}`, 'DOCUMENT_FETCH_STATUS')
  }
  if (fetched.body.kind !== 'html') {
    throw new DocumentError(`fetched resource ${fetched.url} is not HTML`, 'DOCUMENT_FORMAT_UNSUPPORTED')
  }
  if (fetched.body.content.length > config.maxHtmlChars) {
    throw new DocumentError(`HTML input exceeds the ${config.maxHtmlChars}-character limit`, 'DOCUMENT_INPUT_TOO_LARGE')
  }
  const result = await ctx.documents.extract({
    kind: 'html',
    html: fetched.body.content,
    output: input.output,
    maxOutputBytes: config.maxOutputBytes,
    sourceTruncated: fetched.truncated,
    baseUrl: fetched.url,
  }, exec.signal)
  return { source: fetched.url, ...result }
}

const SOURCE_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'file' },
        path: { type: 'string', required: true, description: 'Path resolved by the active filesystem provider.' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'url' },
        url: { type: 'string', required: true, description: 'HTTP(S) URL fetched through the active web provider.' },
      },
    },
  ],
} as const

const METADATA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    author: { type: 'string' },
    subject: { type: 'string' },
    creator: { type: 'string' },
    producer: { type: 'string' },
    creationDate: { type: 'string' },
    modificationDate: { type: 'string' },
  },
} as const

const OUTPUT_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'pdf' },
        source: { type: 'string', required: true },
        metadata: { ...METADATA_SCHEMA, required: true },
        pageCount: { type: 'integer', required: true },
        pageStart: { type: 'integer', required: true },
        pageEnd: { type: 'integer', required: true },
        pages: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              number: { type: 'integer', required: true },
              text: { type: 'string', required: true },
            },
          },
        },
        status: { type: 'string', required: true, enum: ['extracted', 'ocr_required'] },
        truncated: { type: 'boolean', required: true },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        kind: { type: 'string', required: true, const: 'html' },
        source: { type: 'string', required: true },
        content: { type: 'string', required: true },
        output: { type: 'string', required: true, enum: ['markdown', 'text'] },
        title: { type: 'string' },
        byline: { type: 'string' },
        siteName: { type: 'string' },
        language: { type: 'string' },
        excerpt: { type: 'string' },
        canonicalUrl: { type: 'string' },
        sourceTruncated: { type: 'boolean', required: true },
        truncated: { type: 'boolean', required: true },
      },
    },
  ],
} as const

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-document'
/** Services required by document source acquisition, extraction, and model presentation. */
export const inject = ['tools', 'documents', 'fs', 'web', 'systemPrompt']

/** Register `document_extract` and its stable prompt guidance. */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  assertPositiveInteger('maxFileBytes', resolved.maxFileBytes)
  assertPositiveInteger('maxHtmlChars', resolved.maxHtmlChars)
  assertPositiveInteger('maxOutputBytes', resolved.maxOutputBytes)
  assertPositiveInteger('timeoutMs', resolved.timeoutMs)

  ctx.systemPrompt.section({
    name: 'tool:document_extract',
    order: 112,
    text: 'Use document_extract to extract text and metadata from PDF files or the main article content from HTML files and URLs. Use page_start and page_end to narrow PDF results. A PDF result with status ocr_required has no extractable text and needs an OCR-capable provider.',
  })

  ctx.tools.register(defineTool({
    name: 'document_extract',
    description: 'Extract PDF text and metadata, or the main article content from an HTML file or URL.',
    parameters: {
      source: { ...SOURCE_SCHEMA, required: true },
      page_start: { type: 'number', description: 'Inclusive 1-based first PDF page. PDF files only.' },
      page_end: { type: 'number', description: 'Inclusive 1-based last PDF page. PDF files only.' },
      output: { type: 'string', enum: ['markdown', 'text'], description: 'HTML output format. Defaults to markdown.' },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{
        type: 'text',
        text: value.kind === 'pdf'
          ? formatPdfResult(value, resolved.maxOutputBytes)
          : formatHtmlResult(value, resolved.maxOutputBytes),
      }],
    },
    timeoutMs: resolved.timeoutMs,
    isConcurrencySafe: () => true,
    execute: (args, exec) => extractDocument(ctx, exec, args, resolved),
    presentCall(args): GenericCallView {
      if (args.source.kind === 'file') {
        return {
          card: 'generic',
          title: `Extract ${args.source.path}`,
          kind: 'read',
          locations: [{ path: args.source.path }],
        }
      }
      return {
        card: 'generic',
        title: `Extract ${args.source.url}`,
        kind: 'fetch',
        rawInput: args.source.url,
      }
    },
  }))
}

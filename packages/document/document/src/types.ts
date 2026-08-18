/**
 * Provider-neutral requests and results for `ctx.documents`.
 * @module @deepseek-ai/dsh-document/types
 */

/** Optional normalized PDF metadata returned by a provider. */
export interface PdfDocumentMetadata {
  readonly title?: string
  readonly author?: string
  readonly subject?: string
  readonly creator?: string
  readonly producer?: string
  readonly creationDate?: string
  readonly modificationDate?: string
}

/** One extracted PDF page. Page numbers are 1-based. */
export interface PdfDocumentPage {
  readonly number: number
  readonly text: string
}

/** Inclusive 1-based PDF page range. */
export interface PdfPageRange {
  readonly start?: number
  readonly end?: number
}

/** Extract text and metadata from PDF bytes. */
export interface PdfDocumentRequest {
  readonly kind: 'pdf'
  readonly data: Uint8Array
  readonly pages?: PdfPageRange
  readonly maxOutputBytes: number
}

/** Result of deterministic PDF text extraction. */
export interface PdfDocumentResult {
  readonly kind: 'pdf'
  readonly metadata: PdfDocumentMetadata
  readonly pageCount: number
  readonly pageStart: number
  readonly pageEnd: number
  readonly pages: readonly PdfDocumentPage[]
  readonly status: 'extracted' | 'ocr_required'
  readonly truncated: boolean
}

/** Extract the main article from decoded HTML. */
export interface HtmlDocumentRequest {
  readonly kind: 'html'
  readonly html: string
  readonly output: 'markdown' | 'text'
  readonly maxOutputBytes: number
  readonly sourceTruncated: boolean
  readonly baseUrl?: string
}

/** Result of HTML main-content extraction. */
export interface HtmlDocumentResult {
  readonly kind: 'html'
  readonly content: string
  readonly output: 'markdown' | 'text'
  readonly title?: string
  readonly byline?: string
  readonly siteName?: string
  readonly language?: string
  readonly excerpt?: string
  readonly canonicalUrl?: string
  readonly sourceTruncated: boolean
  readonly truncated: boolean
}

/**
 * Merge-extensible request map. A provider package that adds a document kind
 * augments this interface and {@link DocumentResultMap} with the same key.
 */
export interface DocumentRequestMap {
  pdf: PdfDocumentRequest
  html: HtmlDocumentRequest
}

/** Merge-extensible result map paired by key with {@link DocumentRequestMap}. */
export interface DocumentResultMap {
  pdf: PdfDocumentResult
  html: HtmlDocumentResult
}

/** Every document kind known to the current type graph. */
export type DocumentKind = Extract<keyof DocumentRequestMap, string>

/** One request from the merge-extensible document request map. */
export type DocumentRequest = DocumentRequestMap[DocumentKind]

/** One result from the merge-extensible document result map. */
export type DocumentResult = DocumentResultMap[DocumentKind]

/** One named document extraction implementation. */
export interface DocumentProvider {
  readonly id: string
  /** Cheap local usability check; must not perform I/O. */
  available(): boolean
  /** Whether this provider accepts the requested document kind. */
  supports(kind: DocumentKind): boolean
  /**
   * Extract one admitted document and honor cancellation.
   * @param request - provider-neutral content and extraction limits.
   * @param signal - optional cancellation signal.
   * @returns the result paired with the request kind.
   */
  extract<K extends DocumentKind>(request: DocumentRequestMap[K], signal?: AbortSignal): Promise<DocumentResultMap[K]>
}

/**
 * Local document provider using PDF.js for PDF text and Mozilla Readability for HTML articles.
 * It receives admitted content and performs no filesystem or network I/O.
 * @module @deepseek-ai/dsh-document-local
 */

import type { Context } from '@deepseek-ai/cordis'
import { DocumentError } from '@deepseek-ai/dsh-document'
import type {
  DocumentKind,
  DocumentProvider,
  DocumentRequestMap,
  DocumentResultMap,
  HtmlDocumentRequest,
  PdfDocumentRequest,
} from '@deepseek-ai/dsh-document'
import { extractHtml } from './html.ts'
import { extractPdf } from './pdf.ts'

/** Stable provider id used by document runtime selection. */
export const LOCAL_DOCUMENT_PROVIDER_ID = 'local'

/** Deterministic same-process PDF and HTML extraction provider. */
export class LocalDocumentProvider implements DocumentProvider {
  readonly id = LOCAL_DOCUMENT_PROVIDER_ID

  /** The local parser has no credentials or external availability dependency. */
  available(): boolean {
    return true
  }

  /** Local extraction currently supports PDF and HTML. */
  supports(kind: DocumentKind): boolean {
    return kind === 'pdf' || kind === 'html'
  }

  /**
   * Extract one supported admitted document.
   * @param request - provider-neutral document request.
   * @param signal - optional cancellation signal.
   * @returns the result paired with the request kind.
   */
  async extract<K extends DocumentKind>(request: DocumentRequestMap[K], signal?: AbortSignal): Promise<DocumentResultMap[K]> {
    switch (request.kind) {
      case 'pdf':
        return await extractPdf(request as PdfDocumentRequest, signal) as DocumentResultMap[K]
      case 'html':
        return extractHtml(request as HtmlDocumentRequest, signal) as DocumentResultMap[K]
      default:
        throw new DocumentError(`local document provider does not support ${request.kind}`, 'DOCUMENT_FORMAT_UNSUPPORTED')
    }
  }
}

/** Cordis plugin name used by loader diagnostics. */
export const name = 'document-local'
/** Document runtime this provider registers into. */
export const inject = ['documents']

/** Register the local PDF/HTML provider. */
export function apply(ctx: Context): void {
  ctx.documents.registerProvider(new LocalDocumentProvider())
}

export { extractHtml } from './html.ts'
export { extractPdf, pdfError } from './pdf.ts'

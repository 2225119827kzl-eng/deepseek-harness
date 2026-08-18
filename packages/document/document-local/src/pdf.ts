/**
 * Bounded PDF.js text and metadata extraction.
 * @module @deepseek-ai/dsh-document-local/pdf
 */

import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { DocumentError } from '@deepseek-ai/dsh-document'
import type { PdfDocumentMetadata, PdfDocumentRequest, PdfDocumentResult } from '@deepseek-ai/dsh-document'
import { TextRetainer } from '@deepseek-ai/dsh-output-retention'

const encoder = new TextEncoder()

/** Return one non-empty string field from untrusted PDF metadata. */
function metadataString(info: Record<string, unknown>, key: string): string | undefined {
  const value = info[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Normalize the PDF.js info dictionary into provider-neutral metadata keys. */
function normalizeMetadata(info: unknown): PdfDocumentMetadata {
  if (typeof info !== 'object' || info === null || Array.isArray(info)) return {}
  const fields = info as Record<string, unknown>
  return {
    ...metadataString(fields, 'Title') === undefined ? {} : { title: metadataString(fields, 'Title') },
    ...metadataString(fields, 'Author') === undefined ? {} : { author: metadataString(fields, 'Author') },
    ...metadataString(fields, 'Subject') === undefined ? {} : { subject: metadataString(fields, 'Subject') },
    ...metadataString(fields, 'Creator') === undefined ? {} : { creator: metadataString(fields, 'Creator') },
    ...metadataString(fields, 'Producer') === undefined ? {} : { producer: metadataString(fields, 'Producer') },
    ...metadataString(fields, 'CreationDate') === undefined ? {} : { creationDate: metadataString(fields, 'CreationDate') },
    ...metadataString(fields, 'ModDate') === undefined ? {} : { modificationDate: metadataString(fields, 'ModDate') },
  }
}

/** Join PDF.js text items while preserving explicit end-of-line markers. */
function textFromItems(items: readonly unknown[]): string {
  let text = ''
  for (const item of items) {
    if (typeof item !== 'object' || item === null || !('str' in item) || typeof item.str !== 'string') continue
    text += item.str
    text += 'hasEOL' in item && item.hasEOL === true ? '\n' : ' '
  }
  return text.replace(/[ \t]+\n/gu, '\n').replace(/[ \t]+$/gu, '').trim()
}

/** Keep one page prefix under the remaining UTF-8 extraction budget. */
function retainPage(text: string, maxBytes: number): { text: string; bytes: number; truncated: boolean } {
  const retainer = new TextRetainer({ kind: 'head', maxBytes })
  retainer.push(text)
  const retained = retainer.finish()
  return { text: retained.text, bytes: encoder.encode(retained.text).length, truncated: retained.truncated }
}

/** Map a PDF.js rejection to the provider's stable error taxonomy. */
export function pdfError(error: unknown, signal?: AbortSignal): DocumentError {
  if (signal?.aborted === true) {
    return new DocumentError('document extraction was aborted', 'DOCUMENT_ABORTED', { cause: signal.reason ?? error })
  }
  if (error instanceof Error && error.name === 'PasswordException') {
    return new DocumentError('PDF is password protected', 'DOCUMENT_PASSWORD_PROTECTED', { cause: error })
  }
  return new DocumentError('PDF text extraction failed', 'DOCUMENT_PARSE_FAILED', { cause: error })
}

/**
 * Extract selected PDF pages with PDF.js and stop when the output budget is exhausted.
 * @param request - PDF bytes, optional page range, and byte budget.
 * @param signal - optional cancellation signal.
 * @returns metadata, page count, selected page text, status, and truncation.
 */
export async function extractPdf(request: PdfDocumentRequest, signal?: AbortSignal): Promise<PdfDocumentResult> {
  if (!Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 1) {
    throw new DocumentError('maxOutputBytes must be a positive integer', 'DOCUMENT_INVALID_LIMIT')
  }
  if (signal?.aborted === true) throw pdfError(signal.reason, signal)

  const loadingTask = getDocument({
    data: request.data.slice(),
    isEvalSupported: false,
    useSystemFonts: true,
  })
  const abort = () => void loadingTask.destroy()
  signal?.addEventListener('abort', abort, { once: true })
  let document: Awaited<typeof loadingTask.promise> | undefined

  try {
    document = await loadingTask.promise
    const pageStart = request.pages?.start ?? 1
    const pageEnd = request.pages?.end ?? document.numPages
    if (!Number.isInteger(pageStart) || !Number.isInteger(pageEnd) || pageStart < 1 || pageEnd < pageStart || pageEnd > document.numPages) {
      throw new DocumentError(
        `PDF page range ${pageStart}-${pageEnd} is outside 1-${document.numPages}`,
        'DOCUMENT_PAGE_RANGE_INVALID',
      )
    }

    const metadata = normalizeMetadata((await document.getMetadata()).info)
    const pages: Array<{ number: number; text: string }> = []
    let usedBytes = 0
    let truncated = false
    let sawExtractableText = false

    for (let number = pageStart; number <= pageEnd; number++) {
      if (signal?.aborted === true) throw pdfError(signal.reason, signal)
      const page = await document.getPage(number)
      const textContent = await page.getTextContent()
      const pageText = textFromItems(textContent.items)
      if (pageText.length > 0) sawExtractableText = true
      const retained = retainPage(pageText, Math.max(0, request.maxOutputBytes - usedBytes))
      pages.push({ number, text: retained.text })
      usedBytes += retained.bytes
      if (retained.truncated || (usedBytes >= request.maxOutputBytes && number < pageEnd)) {
        truncated = true
        break
      }
    }

    return {
      kind: 'pdf',
      metadata,
      pageCount: document.numPages,
      pageStart,
      pageEnd,
      pages,
      status: sawExtractableText ? 'extracted' : 'ocr_required',
      truncated,
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error
    throw pdfError(error, signal)
  } finally {
    signal?.removeEventListener('abort', abort)
    try {
      if (document === undefined) await loadingTask.destroy()
      else await document.destroy()
    } catch (error) {
      if (signal?.aborted !== true) throw new DocumentError('PDF parser cleanup failed', 'DOCUMENT_CLEANUP_FAILED', { cause: error })
    }
  }
}

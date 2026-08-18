/**
 * Inert HTML main-content extraction with Mozilla Readability.
 * @module @deepseek-ai/dsh-document-local/html
 */

import { Readability } from '@mozilla/readability'
import { JSDOM } from 'jsdom'
import TurndownService from 'turndown'
import { gfm } from '@joplin/turndown-plugin-gfm'
import { DocumentError } from '@deepseek-ai/dsh-document'
import type { HtmlDocumentRequest, HtmlDocumentResult } from '@deepseek-ai/dsh-document'
import { TextRetainer } from '@deepseek-ai/dsh-output-retention'

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
})
turndown.use(gfm)
turndown.remove(['script', 'style', 'noscript'])

/** Retain one UTF-8 prefix under the provider's extraction budget. */
function retainText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const retainer = new TextRetainer({ kind: 'head', maxBytes })
  retainer.push(text)
  const retained = retainer.finish()
  return { text: retained.text, truncated: retained.truncated }
}

/** Resolve retained article links against the admitted document URL. */
function absolutizeLinks(document: Document): void {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    try {
      link.setAttribute('href', link.href)
    } catch {
      // jsdom exposes only string href values here; an invalid relative URL keeps
      // its source attribute because no absolute model-facing target exists.
    }
  }
}

/**
 * Extract one HTML article without executing scripts or loading subresources.
 * @param request - decoded HTML, base URL, output form, and byte budget.
 * @param signal - optional cancellation signal checked around synchronous parsing.
 * @returns normalized article metadata and bounded content.
 */
export function extractHtml(request: HtmlDocumentRequest, signal?: AbortSignal): HtmlDocumentResult {
  if (!Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 1) {
    throw new DocumentError('maxOutputBytes must be a positive integer', 'DOCUMENT_INVALID_LIMIT')
  }
  if (signal?.aborted === true) {
    throw new DocumentError('document extraction was aborted', 'DOCUMENT_ABORTED', { cause: signal.reason })
  }

  let dom: JSDOM
  try {
    dom = new JSDOM(request.html, {
      ...request.baseUrl === undefined ? {} : { url: request.baseUrl },
      contentType: 'text/html',
    })
  } catch (error) {
    throw new DocumentError('HTML could not be parsed', 'DOCUMENT_PARSE_FAILED', { cause: error })
  }

  try {
    const sourceDocument = dom.window.document
    const canonicalUrl = sourceDocument.querySelector<HTMLLinkElement>('link[rel~="canonical"][href]')?.href
    const article = new Readability(sourceDocument).parse()
    if (article === null) {
      throw new DocumentError('HTML does not contain an extractable main article', 'DOCUMENT_PARSE_FAILED')
    }
    if (signal?.aborted === true) {
      throw new DocumentError('document extraction was aborted', 'DOCUMENT_ABORTED', { cause: signal.reason })
    }

    let content: string
    if (request.output === 'text') {
      content = article.textContent.trim()
    } else {
      const articleDom = new JSDOM(`<article>${article.content}</article>`, {
        ...request.baseUrl === undefined ? {} : { url: request.baseUrl },
        contentType: 'text/html',
      })
      try {
        absolutizeLinks(articleDom.window.document)
        content = turndown.turndown(articleDom.window.document.body).trim()
      } finally {
        articleDom.window.close()
      }
    }

    const retained = retainText(content, request.maxOutputBytes)
    return {
      kind: 'html',
      content: retained.text,
      output: request.output,
      ...article.title.length > 0 ? { title: article.title } : {},
      ...article.byline?.length ? { byline: article.byline } : {},
      ...article.siteName?.length ? { siteName: article.siteName } : {},
      ...article.lang?.length ? { language: article.lang } : {},
      ...article.excerpt?.length ? { excerpt: article.excerpt } : {},
      ...canonicalUrl?.length ? { canonicalUrl } : {},
      sourceTruncated: request.sourceTruncated,
      truncated: retained.truncated,
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error
    throw new DocumentError('HTML main-content extraction failed', 'DOCUMENT_PARSE_FAILED', { cause: error })
  } finally {
    dom.window.close()
  }
}

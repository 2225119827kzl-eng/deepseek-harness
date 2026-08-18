/**
 * Service Definition for document extraction (`ctx.documents`). Providers register named
 * implementations; extraction resolves a usable provider for the requested kind at call time.
 * @module @deepseek-ai/dsh-document
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { DocumentError } from './error.ts'
import type { DocumentKind, DocumentProvider, DocumentRequestMap, DocumentResultMap } from './types.ts'

export { DocumentError } from './error.ts'
export type {
  DocumentKind,
  DocumentProvider,
  DocumentRequest,
  DocumentRequestMap,
  DocumentResult,
  DocumentResultMap,
  HtmlDocumentRequest,
  HtmlDocumentResult,
  PdfDocumentMetadata,
  PdfDocumentPage,
  PdfDocumentRequest,
  PdfDocumentResult,
  PdfPageRange,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    documents: DocumentRuntime
  }
}

/** Provider selection config for the document runtime. */
export interface DocumentRuntimeConfig {
  /** Explicit provider id. Omitted auto-selects exactly one usable supporting provider. */
  readonly provider?: string
}

/** Provider registry and execution-time selector for document extraction. */
export class DocumentRuntime extends Service {
  static Config: z<DocumentRuntimeConfig> = z.object({
    provider: z.string(),
  })

  private readonly providers = new Map<string, DocumentProvider>()
  private readonly providerId: string | undefined

  constructor(ctx: Context, config: DocumentRuntimeConfig = {}) {
    super(ctx, 'documents')
    this.providerId = config.provider
  }

  /**
   * Register a provider for this fiber's lifetime.
   * @param provider - named provider contribution.
   * @returns a disposer that unregisters this exact contribution.
   * @throws {@link DocumentError} `DOCUMENT_DUPLICATE_PROVIDER` when the id exists.
   */
  registerProvider(provider: DocumentProvider): () => void {
    if (this.providers.has(provider.id)) {
      throw new DocumentError(`a document provider with id "${provider.id}" is already registered`, 'DOCUMENT_DUPLICATE_PROVIDER')
    }
    const dispose = this.ctx.effect(function* () {
      this.providers.set(provider.id, provider)
      yield () => this.providers.delete(provider.id)
    }.bind(this), 'documents.registerProvider()')
    return () => void dispose()
  }

  /**
   * Extract one document through the selected provider.
   * @param request - admitted content and extraction limits.
   * @param signal - optional cancellation signal forwarded to the provider.
   * @returns the result paired with `request.kind`.
   * @throws {@link DocumentError} when provider selection cannot resolve.
   */
  extract<K extends DocumentKind>(request: DocumentRequestMap[K], signal?: AbortSignal): Promise<DocumentResultMap[K]> {
    return this.resolveProvider(request.kind).extract(request, signal)
  }

  private resolveProvider(kind: DocumentKind): DocumentProvider {
    if (this.providerId !== undefined) {
      const provider = this.providers.get(this.providerId)
      if (provider === undefined) {
        throw new DocumentError(`configured document provider "${this.providerId}" is not registered`, 'DOCUMENT_PROVIDER_CONFIGURED_MISSING')
      }
      if (!provider.available()) {
        throw new DocumentError(`configured document provider "${this.providerId}" is unavailable`, 'DOCUMENT_PROVIDER_CONFIGURED_UNAVAILABLE')
      }
      if (!provider.supports(kind)) {
        throw new DocumentError(`configured document provider "${this.providerId}" does not support ${kind}`, 'DOCUMENT_PROVIDER_CONFIGURED_UNSUPPORTED')
      }
      return provider
    }

    const usable = [...this.providers.values()].filter(provider => provider.available() && provider.supports(kind))
    const [single] = usable
    if (single === undefined) {
      throw new DocumentError(`no usable document provider supports ${kind}`, 'DOCUMENT_PROVIDER_UNAVAILABLE')
    }
    if (usable.length > 1) {
      const ids = usable.map(provider => provider.id).join(', ')
      throw new DocumentError(`multiple usable document providers support ${kind} (${ids}); configure one explicitly`, 'DOCUMENT_PROVIDER_AMBIGUOUS')
    }
    return single
  }
}

export default DocumentRuntime

/**
 * Structured errors for document provider selection and extraction.
 * @module @deepseek-ai/dsh-document/error
 */

import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Machine-routable document failure with an open provider-extensible code. */
export class DocumentError extends HarnessError {}

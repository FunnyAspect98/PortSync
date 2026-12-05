import { env } from '../config/env.js'
import { AppError } from '../utils/errors.js'

/** HTTP client for Person 3's FastAPI service. Failures are surfaced, never replaced with made-up results. */
export async function callIntelligence(path, payload) {
  let response
  try {
    response = await fetch(`${env.intelligenceUrl}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      signal: AbortSignal.timeout(env.intelligenceTimeoutMs),
    })
  } catch (error) {
    const timedOut = error.name === 'TimeoutError'
    throw new AppError(503, timedOut ? 'INTELLIGENCE_TIMEOUT' : 'INTELLIGENCE_UNAVAILABLE',
      timedOut ? 'The optimization service did not respond in time. No result was generated.' : 'The optimization service is unavailable. No result was generated.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new AppError(502, 'INTELLIGENCE_ERROR', `The optimization service rejected the request (HTTP ${response.status})`, body?.detail ?? body)
  if (!body || typeof body !== 'object') throw new AppError(502, 'INTELLIGENCE_ERROR', 'The optimization service returned an unreadable response')
  return body
}

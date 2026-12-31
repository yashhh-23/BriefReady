import type { IncomingMessage, ServerResponse } from 'node:http';
import { loadServerAiConfig } from '../server/ai/config.js';
import { buildServerAttemptLog } from '../server/ai/metrics.js';
import { createInMemoryPolicy } from '../server/ai/policy.js';
import { routeHybridAnalysis } from '../server/ai/router.js';
import {
  AnalyzeRequestSchema,
  countUnicodeCodePoints,
  HYBRID_SCHEMA_VERSION,
  isBlankOrInvisible,
  MAX_CODE_POINTS,
  MAX_REQUEST_BYTES,
  type AnalyzeResponsePayload,
} from '../shared/analysis.js';

const sharedPolicy = createInMemoryPolicy(loadServerAiConfig().dailyRequestCap);

function sendJson(res: ServerResponse, statusCode: number, body: AnalyzeResponsePayload): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

function readRawBodyBounded(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;

    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        // A04 fix: drain remaining bytes instead of destroying socket so the 413 JSON response delivers cleanly.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      finish(tooLarge ? null : Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => finish(null));
  });
}

function isOriginAllowed(req: IncomingMessage, allowedOrigins: string[]): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Same-origin curl/server probes without Origin header
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(origin);
  }
  const host = req.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['METHOD_NOT_ALLOWED'],
      partialCoverage: false,
    });
    return;
  }

  const config = loadServerAiConfig();
  if (!isOriginAllowed(req, config.allowedOrigins)) {
    sendJson(res, 403, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'policy_blocked',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['ORIGIN_NOT_ALLOWED'],
      partialCoverage: false,
    });
    return;
  }

  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    sendJson(res, 415, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['UNSUPPORTED_CONTENT_TYPE'],
      partialCoverage: false,
    });
    return;
  }

  const rawBody = await readRawBodyBounded(req, MAX_REQUEST_BYTES);
  if (rawBody === null) {
    sendJson(res, 413, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['BODY_TOO_LARGE'],
      partialCoverage: false,
    });
    return;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['INVALID_JSON'],
      partialCoverage: false,
    });
    return;
  }

  const parsed = AnalyzeRequestSchema.safeParse(parsedJson);
  if (!parsed.success) {
    sendJson(res, 400, {
      requestId: 'invalid',
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['SCHEMA_VALIDATION_FAILED'],
      partialCoverage: false,
    });
    return;
  }

  const payload = parsed.data;
  if (isBlankOrInvisible(payload.source) || countUnicodeCodePoints(payload.source) > MAX_CODE_POINTS) {
    sendJson(res, 400, {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'invalid_request',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['INVALID_SOURCE_LENGTH'],
      partialCoverage: false,
    });
    return;
  }

  const abortController = new AbortController();
  // In Node.js 18+/24, req 'close' fires after the request body finishes reading —
  // only abort when the response closes before finishing!
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const startedAt = Date.now();
  try {
    const result = await routeHybridAnalysis(payload, {
      config,
      policy: sharedPolicy,
      externalSignal: abortController.signal,
    });
    console.info(JSON.stringify(buildServerAttemptLog(result, Date.now() - startedAt)));
    const httpCode = result.status === 'rate_limited' ? 429 : 200;
    sendJson(res, httpCode, result);
  } catch {
    sendJson(res, 500, {
      requestId: payload.requestId,
      schemaVersion: HYBRID_SCHEMA_VERSION,
      status: 'unavailable',
      provider: null,
      candidates: [],
      gaps: [],
      diagnostics: ['INTERNAL_ROUTER_ERROR'],
      partialCoverage: false,
    });
  }
}

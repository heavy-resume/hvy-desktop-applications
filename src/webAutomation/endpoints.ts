import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { stableJson } from '../webCapabilities';
import { WebAutomationError } from './errors';
import type { HostRequest } from './host';
import type { ServedDocumentDefinition } from './servedDocuments';

export interface ApiEndpointDefinition {
  id: string;
  name: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Same-origin path template, e.g. /api/v1/reports/{id}: on the block's page origin, or on `origin`. */
  path: string;
  /**
   * One of the block's call origins (`callOrigins`), when the endpoint is on that site rather than the page's: the
   * worker loads that origin's root page, in the profile, and calls from there.
   */
  origin?: string;
  /** JSON Schema object; its properties are the only accepted inputs. */
  inputSchema: Record<string, unknown>;
  /** The header carrying a stable key: the caller's (a queue entry's), or derived from `fromInputs`. */
  idempotency?: { header: string; fromInputs?: string[] };
  /**
   * Headers sent with every call, by name, in place of Galaxy's own of that name (Accept; Content-Type on a call with a
   * body). Not those the browser sets itself (FORBIDDEN_HEADERS), which a page's fetch can't send.
   */
  headers?: Record<string, string>;
  errorMessagePointer?: string;
  timeoutMs?: number;
  /** The response hands out an HVY document (see servedDocuments.ts). */
  servesDocument?: ServedDocumentDefinition;
}

export const DEFAULT_ENDPOINT_TIMEOUT_MS = 15_000;
export const MAX_ENDPOINT_TIMEOUT_MS = 60_000;

const PATH_PARAMETER = /\{([A-Za-z0-9_]+)\}/g;

export function isConsequentialEndpoint(endpoint: ApiEndpointDefinition): boolean {
  return endpoint.method !== 'GET';
}

export function endpointTimeoutMs(endpoint: ApiEndpointDefinition): number {
  return Math.min(Math.max(endpoint.timeoutMs ?? DEFAULT_ENDPOINT_TIMEOUT_MS, 1), MAX_ENDPOINT_TIMEOUT_MS);
}

function declaredInputs(endpoint: ApiEndpointDefinition): Set<string> {
  const properties = endpoint.inputSchema.properties;
  return new Set(properties && typeof properties === 'object' && !Array.isArray(properties) ? Object.keys(properties) : []);
}

/** Inputs declared with `"x-hvy-source": "document-text"`, filled from the document an endpoint serves. */
export function documentTextInputs(endpoint: ApiEndpointDefinition): string[] {
  const properties = endpoint.inputSchema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
  return Object.entries(properties as Record<string, unknown>)
    .filter(([, schema]) => Boolean(schema) && typeof schema === 'object' && (schema as Record<string, unknown>)['x-hvy-source'] === 'document-text')
    .map(([name]) => name);
}

/**
 * For a document-text input: the endpoint that serves its document
 * (`x-hvy-document-endpoint`), the input holding the document's ID
 * (`x-hvy-document-id`), and the input its revision fills
 * (`x-hvy-document-revision`).
 */
export function documentInputLinks(endpoint: ApiEndpointDefinition, inputName: string): { endpointId: string | null; idInput: string | null; revisionInput: string | null } {
  const properties = endpoint.inputSchema.properties as Record<string, Record<string, unknown>> | undefined;
  const schema = properties?.[inputName] ?? {};
  return {
    endpointId: typeof schema['x-hvy-document-endpoint'] === 'string' ? schema['x-hvy-document-endpoint'] : null,
    idInput: typeof schema['x-hvy-document-id'] === 'string' ? schema['x-hvy-document-id'] : null,
    revisionInput: typeof schema['x-hvy-document-revision'] === 'string' ? schema['x-hvy-document-revision'] : null,
  };
}

/** The one input of an endpoint that serves a document, which takes the document's ID. */
export function onlyInput(endpoint: ApiEndpointDefinition): string {
  const names = [...declaredInputs(endpoint)];
  if (names.length !== 1) throw new WebAutomationError('invalid_request', `"${endpoint.name}" must take exactly one input, the document ID.`);
  return names[0];
}

export function idempotencyKey(endpoint: ApiEndpointDefinition, input: Record<string, unknown>): string | null {
  if (!endpoint.idempotency?.fromInputs) return null;
  const source = endpoint.idempotency.fromInputs.map((name) => [name, input[name]]);
  return `hvy-${bytesToHex(sha256(new TextEncoder().encode(`${endpoint.id}\0${stableJson(source)}`))).slice(0, 32)}`;
}

/** What an endpoint call accepts in answer. */
export const ACCEPT = 'application/json, text/plain, */*';

/**
 * Headers a page's fetch can't set (the Fetch standard's forbidden request headers, and its Proxy- and Sec- prefixes):
 * the browser sends its own, so an endpoint naming one is refused rather than having it silently dropped.
 */
export const FORBIDDEN_HEADERS = new Set([
  'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection',
  'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer',
  'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent', 'via',
]);

export function isForbiddenHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return FORBIDDEN_HEADERS.has(lower) || lower.startsWith('proxy-') || lower.startsWith('sec-');
}

/** Resolves an endpoint and its inputs into a request locked to the page origin. */
export function resolveEndpointRequest(
  pageUrl: string,
  endpoint: ApiEndpointDefinition,
  input: Record<string, unknown>,
  options: { idempotencyKey?: string } = {},
): HostRequest {
  const origin = new URL(pageUrl).origin;
  if (!endpoint.path.startsWith('/') || endpoint.path.startsWith('//')) {
    throw new WebAutomationError('invalid_request', `Endpoint "${endpoint.id}" must use a same-origin path.`);
  }
  const declared = declaredInputs(endpoint);
  const unknown = Object.keys(input).filter((name) => !declared.has(name));
  if (unknown.length) {
    throw new WebAutomationError('invalid_request', `Endpoint "${endpoint.id}" does not accept: ${unknown.join(', ')}.`);
  }
  const pathNames = new Set<string>();
  const path = endpoint.path.replace(PATH_PARAMETER, (_match, name: string) => {
    const value = input[name];
    if (value === undefined || value === null || value === '') {
      throw new WebAutomationError('invalid_request', `Endpoint "${endpoint.id}" needs "${name}".`);
    }
    pathNames.add(name);
    return encodeURIComponent(String(value));
  });
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password) {
    throw new WebAutomationError('invalid_request', `Endpoint "${endpoint.id}" resolved outside ${origin}.`);
  }
  const bodyInput = Object.fromEntries(Object.entries(input).filter(([name]) => !pathNames.has(name)));
  const hasBody = endpoint.method !== 'GET' && endpoint.method !== 'DELETE';
  if (!hasBody && Object.keys(bodyInput).length) {
    throw new WebAutomationError('invalid_request', `Endpoint "${endpoint.id}" only accepts path inputs.`);
  }
  // JSON first, as browsers' and HTTP libraries' defaults ask, but not JSON alone: an endpoint that answers in plain text
  // is refused otherwise (Yahoo's crumb: 406 Not Acceptable).
  const headers: Record<string, string> = { Accept: ACCEPT };
  if (hasBody) headers['Content-Type'] = 'application/json';
  // The endpoint's own, in place of Galaxy's of the same name, whatever its case.
  for (const [name, value] of Object.entries(endpoint.headers ?? {})) {
    for (const existing of Object.keys(headers)) if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
    headers[name] = value;
  }
  const key = options.idempotencyKey ?? idempotencyKey(endpoint, input);
  if (key && endpoint.idempotency) headers[endpoint.idempotency.header] = key;
  return {
    url: url.href,
    method: endpoint.method,
    headers,
    ...(hasBody ? { body: JSON.stringify(bodyInput) } : {}),
  };
}

export function readJsonPointer(value: unknown, pointer: string): unknown {
  if (!pointer) return value;
  return pointer.split('/').slice(1).reduce<unknown>((current, rawSegment) => {
    if (!current || typeof current !== 'object') return undefined;
    const segment = rawSegment.replaceAll('~1', '/').replaceAll('~0', '~');
    return (current as Record<string, unknown>)[segment];
  }, value);
}

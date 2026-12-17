import { DigestAuth } from "./digest-auth.js";
import type { OpenXEConfig } from "../config.js";
import { detectApiPath, API_PATH_CANDIDATES } from "./api-path-detector.js";

export interface Pagination {
  totalCount: number;
  page: number;
  itemsPerPage: number;
}

export interface ApiResponse<T = unknown> {
  data: T;
  pagination?: Pagination;
}

export interface LegacyResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

export class OpenXEApiError extends Error {
  constructor(
    public readonly code: number,
    public readonly httpCode: number,
    message: string,
    public readonly href?: string
  ) {
    super(message);
    this.name = "OpenXEApiError";
  }
}

/**
 * Thrown when an error response body is not JSON — typically an Apache
 * HTML error page, which means the request never reached OpenXE.
 */
export class UnparseableBodyError extends OpenXEApiError {
  constructor(
    httpCode: number,
    public readonly bodyKind: "html" | "empty" | "unknown",
    message: string
  ) {
    super(7499, httpCode, message);
    this.name = "UnparseableBodyError";
  }
}

/**
 * Thrown when a REST v1 endpoint returns 404, meaning the endpoint
 * is not registered on this OpenXE instance (module not installed/enabled).
 */
export class EndpointNotAvailableError extends Error {
  constructor(public readonly path: string) {
    super(
      `Resource not available on this OpenXE instance: ${path}`
    );
    this.name = "EndpointNotAvailableError";
  }
}

type FetchFn = typeof globalThis.fetch;

/**
 * HTTP client for OpenXE API with automatic Digest Auth handling.
 *
 * - Caches nonce across requests for the nonce's 24h lifetime
 * - Automatically re-authenticates on nonce expiry (401 after cached nonce)
 * - Supports REST v1 (GET/POST/PUT/DELETE) and Legacy API (POST /api/{Action})
 */
export class OpenXEClient {
  private auth: DigestAuth;
  private fetchFn: FetchFn;
  private resolvedApiPath: string | null;
  private detectionPromise: Promise<string> | null = null;

  constructor(
    private config: OpenXEConfig,
    fetchFn?: FetchFn
  ) {
    this.auth = new DigestAuth(config.username, config.password);
    this.fetchFn = fetchFn ?? globalThis.fetch.bind(globalThis);
    this.resolvedApiPath = config.apiPath;
  }

  /**
   * Resolve the effective API base URL. With an explicit apiPath this is
   * static; otherwise the path is auto-detected once and cached for the
   * process lifetime. A failed detection clears the cache so the next
   * request retries (lazy fallback).
   */
  private async apiBase(): Promise<string> {
    if (this.resolvedApiPath !== null) {
      return `${this.config.baseUrl}${this.resolvedApiPath}`;
    }
    if (!this.detectionPromise) {
      this.detectionPromise = detectApiPath(
        this.config.baseUrl,
        this.fetchFn,
        this.config.timeout
      );
    }
    try {
      const path = await this.detectionPromise;
      if (this.resolvedApiPath === null) {
        this.resolvedApiPath = path;
        console.error(`[openxe-mcp] OpenXE API path detected: ${path}`);
      }
      return `${this.config.baseUrl}${this.resolvedApiPath}`;
    } catch (err) {
      this.detectionPromise = null;
      throw err;
    }
  }

  /**
   * Eager detection at server startup. Never throws — an unreachable
   * OpenXE must not prevent the MCP server from starting; the next
   * request retries lazily.
   */
  startApiPathDetection(): void {
    if (this.config.apiPath !== null) return;
    void this.apiBase().catch((err) => {
      const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
      console.error(
        `[openxe-mcp] API path detection at startup failed (${reason}) — will retry on first request.`
      );
    });
  }

  /**
   * GET a REST v1 endpoint. Returns parsed JSON data + pagination headers.
   *
   * 404 handling: many REST v1 endpoints return 404 when the module is not
   * registered on a particular OpenXE instance. For list endpoints (path
   * without a trailing numeric ID) we return an empty result set. For single-
   * resource endpoints we throw {@link EndpointNotAvailableError}.
   */
  async get<T = unknown>(
    path: string,
    params?: Record<string, string | number | undefined>
  ): Promise<ApiResponse<T>> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path, params);

      let response: Response;
      try {
        response = await this.authenticatedRequest("GET", url);
      } catch (err) {
        if (
          err instanceof OpenXEApiError &&
          err.httpCode === 404 &&
          !(err instanceof UnparseableBodyError && err.bodyKind === "html")
        ) {
          return this.handle404<T>(path);
        }
        throw err;
      }

      const data = (await response.json()) as T;
      const pagination = this.extractPagination(response.headers);

      return { data, pagination };
    });
  }

  /**
   * Decide how to handle a 404 based on whether the path looks like a list
   * endpoint or a single-resource endpoint.
   */
  private handle404<T>(path: string): ApiResponse<T> {
    // A path ending with a numeric segment (e.g. /v1/artikel/42) is a
    // single-resource lookup — the caller expects exactly one item.
    const isSingleResource = /\/\d+$/.test(path);

    if (isSingleResource) {
      throw new EndpointNotAvailableError(path);
    }

    // List endpoint — return an empty collection so callers can proceed.
    return { data: [] as unknown as T, pagination: undefined };
  }

  /**
   * GET a raw binary response (e.g. PDF). Performs the same Digest Auth
   * handshake as {@link get} but does NOT attempt JSON parsing. Returns the
   * response body as a Node.js Buffer together with the Content-Type header.
   */
  async getRaw(
    path: string,
    params?: Record<string, string>
  ): Promise<{ data: Buffer; contentType: string }> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path, params);
      const response = await this.authenticatedRequest("GET", url);

      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      const arrayBuf = await response.arrayBuffer();
      const data = Buffer.from(arrayBuf);

      return { data, contentType };
    });
  }

  /**
   * POST to a REST v1 endpoint (e.g., creating delivery addresses).
   */
  async post<T = unknown>(
    path: string,
    body: Record<string, unknown>
  ): Promise<ApiResponse<T>> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path);
      const response = await this.authenticatedRequest("POST", url, body);
      const data = (await response.json()) as T;
      return { data };
    });
  }

  /**
   * POST to a REST v1 endpoint with URL-encoded form data.
   * Used for endpoints that reject JSON (e.g. /v1/dateien).
   */
  async postForm<T = unknown>(
    path: string,
    data: Record<string, string>
  ): Promise<ApiResponse<T>> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path);
      const rawBody = new URLSearchParams(data).toString();
      const response = await this.authenticatedRequest("POST", url, undefined, {
        rawBody,
        contentType: "application/x-www-form-urlencoded",
      });
      const responseData = (await response.json()) as T;
      return { data: responseData };
    });
  }

  /**
   * PUT to a REST v1 endpoint.
   */
  async put<T = unknown>(
    path: string,
    body: Record<string, unknown>
  ): Promise<ApiResponse<T>> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path);
      const response = await this.authenticatedRequest("PUT", url, body);
      const data = (await response.json()) as T;
      return { data };
    });
  }

  /**
   * DELETE a REST v1 resource.
   */
  /** OpenXE answers 200 with a body; 204 (without one) is accepted as well. */
  async delete<T = unknown>(path: string): Promise<ApiResponse<T | undefined>> {
    return this.withSelfHealing(async (base) => {
      const url = this.buildUrl(base, path);
      const response = await this.authenticatedRequest("DELETE", url);
      if (response.status !== 200 && response.status !== 204) {
        await this.handleErrorResponse(response);
      }
      const text = response.status === 200 ? await response.text() : "";
      return { data: text.trim() === "" ? undefined : (JSON.parse(text) as T) };
    });
  }

  /**
   * POST to Legacy API endpoint: POST /api/{action} with body {"data": {...}}.
   *
   * Some OpenXE instances return XML instead of JSON for legacy endpoints.
   * We attempt JSON parsing first; if the response is XML we extract a
   * simple key/value result from the XML body.
   */
  async legacyPost<T = unknown>(
    action: string,
    data: Record<string, unknown>
  ): Promise<LegacyResponse<T>> {
    return this.withSelfHealing(async (base) => {
      const url = `${base}/${action}`;
      const response = await this.authenticatedRequest("POST", url, {
        data,
      });

      const contentType = response.headers.get("content-type") ?? "";
      const text = await response.text();

      let result: LegacyResponse<T>;

      const isXml = contentType.includes("xml")
        || text.trimStart().startsWith("<?xml")
        || (text.trimStart().startsWith("<") && !text.trimStart().startsWith("<!")); // not HTML doctype

      if (isXml) {
        result = this.parseLegacyXml<T>(text);
      } else {
        try {
          result = this.normaliseLegacyJson<T>(JSON.parse(text));
        } catch {
          // Last resort: maybe it's XML without proper content-type
          if (text.includes("<") && text.includes(">")) {
            result = this.parseLegacyXml<T>(text);
          } else {
            throw new OpenXEApiError(
              0,
              response.status,
              `Legacy API ${action}: unparseable response — ${text.substring(0, 120)}`
            );
          }
        }
      }

      if (!result.success) {
        throw new OpenXEApiError(
          0,
          400,
          result.error ?? `Legacy API ${action} failed`
        );
      }

      return result;
    });
  }

  /**
   * Normalise a parsed JSON legacy response into our LegacyResponse shape.
   *
   * OpenXE legacy JSON format:
   *   { status: { action, message, messageCode: "1" }, data: { ... } }
   *
   * We map messageCode "1" -> success: true.
   */
  private normaliseLegacyJson<T>(raw: any): LegacyResponse<T> {
    // Already in our expected shape (has explicit "success" key)
    if (typeof raw.success === "boolean") {
      return raw as LegacyResponse<T>;
    }

    // OpenXE native format: status.messageCode + data
    // Data may live in raw.data OR raw.xml (nested XML-style responses like
    // ZeiterfassungGet, StechuhrSummary, AdresseListeGet).
    if (raw?.status?.messageCode !== undefined || raw?.status?.messagecode !== undefined) {
      const messageCode = raw.status.messageCode ?? raw.status.messagecode;
      const success = messageCode === "1" || messageCode === 1;
      const error = success ? undefined : (raw?.status?.message ?? "Unknown legacy error");
      const payload = raw.data ?? raw.xml;
      return { success, data: payload as T, error };
    }

    // Some legacy endpoints return { xml: { ... } } with no status wrapper.
    // A 200 HTTP response is itself proof of success.
    if (raw?.xml !== undefined) {
      return { success: true, data: raw.xml as T };
    }

    // Fallback: treat any 200-level JSON blob as success with the whole body as data.
    return { success: true, data: raw as T };
  }

  /**
   * Minimal XML parser for legacy API responses.
   *
   * Typical shape from OpenXE:
   *   <response>
   *     <status><action>...</action><message>OK</message><messageCode>1</messageCode></status>
   *     <xml><key>value</key>...</xml>
   *   </response>
   */
  private parseLegacyXml<T>(xml: string): LegacyResponse<T> {
    // Determine success from <messageCode>1</messageCode>
    const codeMatch = xml.match(/<messageCode>\s*(\d+)\s*<\/messageCode>/i);
    const success = codeMatch ? codeMatch[1] === "1" : !xml.includes("<error>");

    // Extract <message> for error reporting
    const msgMatch = xml.match(/<message>([\s\S]*?)<\/message>/i);

    // Extract payload: <xml>...</xml> or <data>...</data>
    const payloadMatch = xml.match(/<(?:xml|data)>([\s\S]*?)<\/(?:xml|data)>/i);
    const payloadXml = payloadMatch ? payloadMatch[1] : xml;

    // Parse child elements into a record
    const record: Record<string, string> = {};
    const tagRegex = /<(\w+)>([\s\S]*?)<\/\1>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRegex.exec(payloadXml)) !== null) {
      if (["response", "status", "xml", "data"].includes(m[1].toLowerCase())) continue;
      record[m[1]] = m[2].trim();
    }

    return {
      success,
      data: (Object.keys(record).length > 0 ? record : payloadXml.trim()) as unknown as T,
      error: success ? undefined : (msgMatch?.[1]?.trim() ?? "Unknown XML error"),
    };
  }

  /** Apache-HTML-403/404 bei aktiver Auto-Detection = Pfad-Problem. */
  private isPathProblem(err: unknown): err is UnparseableBodyError {
    return (
      err instanceof UnparseableBodyError &&
      err.bodyKind === "html" &&
      (err.httpCode === 403 || err.httpCode === 404) &&
      this.config.apiPath === null
    );
  }

  /**
   * Runs a request against the resolved API base. If the request fails
   * with an Apache-blocked-path signature, the path is re-detected and
   * the request retried exactly once. Errors from the retry propagate
   * unchanged (loop guard).
   */
  private async withSelfHealing<T>(run: (base: string) => Promise<T>): Promise<T> {
    const base = await this.apiBase();
    try {
      return await run(base);
    } catch (err) {
      if (!this.isPathProblem(err)) throw err;

      const oldPath = this.resolvedApiPath;
      this.resolvedApiPath = null;
      this.detectionPromise = null;

      let newBase: string;
      try {
        newBase = await this.apiBase();
      } catch {
        this.resolvedApiPath = oldPath; // restore: detection found nothing better
        throw new OpenXEApiError(
          7499,
          err.httpCode,
          `${err.message}\nAPI path re-detection found no working alternative ` +
            `(tried: ${API_PATH_CANDIDATES.join(", ")}). The previously working path may have ` +
            `been blocked server-side (.htaccess / vhost config).`
        );
      }

      if (newBase === base) {
        throw new OpenXEApiError(
          7499,
          err.httpCode,
          `${err.message}\nAPI path re-detection returned the same path — the server is ` +
            `blocking this specific request path.`
        );
      }

      console.error(
        `[openxe-mcp] API path changed server-side — switched from ${oldPath} and retrying once.`
      );
      return await run(newBase);
    }
  }

  private buildUrl(
    base: string,
    path: string,
    params?: Record<string, string | number | undefined>
  ): string {
    const url = new URL(`${base}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  /**
   * Execute a fetch call with the configured timeout applied via AbortController.
   */
  private async fetchWithTimeout(
    url: string,
    init: RequestInit
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.config.timeout);
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async authenticatedRequest(
    method: string,
    url: string,
    body?: Record<string, unknown>,
    options?: { rawBody?: string; contentType?: string }
  ): Promise<Response> {
    const parsed = new URL(url);
    const uri = parsed.search ? `${parsed.pathname}${parsed.search}` : parsed.pathname;
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    // Determine serialised body and content-type
    const serialisedBody = options?.rawBody ?? (body ? JSON.stringify(body) : undefined);
    if (serialisedBody !== undefined) {
      headers["Content-Type"] = options?.contentType ?? "application/json";
    }

    // If we have a cached challenge, try the authenticated request first
    if (this.auth.hasChallenge()) {
      headers.Authorization = this.auth.generateHeader(method, uri);

      const response = await this.fetchWithTimeout(url, {
        method,
        headers,
        body: serialisedBody,
      });

      // If not 401, we're done
      if (response.status !== 401) {
        if (response.status >= 400) {
          await this.handleErrorResponse(response);
        }
        return response;
      }

      // 401 means nonce expired — parse new challenge and fall through
      const wwwAuth = response.headers.get("www-authenticate");
      if (wwwAuth) {
        this.auth.parseChallenge(wwwAuth);
      }
    }

    // No cached challenge or nonce expired — do initial 401 handshake
    if (!this.auth.hasChallenge()) {
      const challengeResponse = await this.fetchWithTimeout(url, {
        method,
        headers: { Accept: "application/json" },
      });

      if (challengeResponse.status !== 401) {
        // Unexpected — server didn't challenge us
        if (challengeResponse.status >= 400) {
          await this.handleErrorResponse(challengeResponse);
        }
        return challengeResponse;
      }

      const wwwAuth = challengeResponse.headers.get("www-authenticate");
      if (!wwwAuth) {
        throw new OpenXEApiError(
          7411,
          401,
          "Server returned 401 without WWW-Authenticate header"
        );
      }

      this.auth.parseChallenge(wwwAuth);
    }

    // Now send the authenticated request
    headers.Authorization = this.auth.generateHeader(method, uri);

    const response = await this.fetchWithTimeout(url, {
      method,
      headers,
      body: serialisedBody,
    });

    if (response.status >= 400) {
      await this.handleErrorResponse(response);
    }

    return response;
  }

  private async handleErrorResponse(response: Response): Promise<never> {
    let text = "";
    try {
      text = await response.text();
    } catch {
      // body not readable
    }

    let errorBody: any;
    try {
      errorBody = JSON.parse(text);
    } catch {
      const trimmed = text.trim();
      const kind: "html" | "empty" | "unknown" =
        trimmed.startsWith("<") ? "html" : trimmed === "" ? "empty" : "unknown";
      const message =
        kind === "html"
          ? `HTTP ${response.status} with non-JSON body — the web server returned an HTML error page ` +
            `instead of an API response (request likely blocked before reaching OpenXE).`
          : `HTTP ${response.status} with unparseable body`;
      throw new UnparseableBodyError(response.status, kind, message);
    }

    if (errorBody?.error) {
      throw new OpenXEApiError(
        errorBody.error.code ?? 7499,
        errorBody.error.http_code ?? response.status,
        errorBody.error.message ?? "Unknown error",
        errorBody.error.href
      );
    }

    throw new OpenXEApiError(
      7499,
      response.status,
      `HTTP ${response.status}`
    );
  }

  private extractPagination(
    headers: Headers | Map<string, string>
  ): Pagination | undefined {
    const get = (key: string) =>
      headers instanceof Map ? headers.get(key) : headers.get(key);

    const totalCount = get("x-total-count");
    if (!totalCount) return undefined;

    return {
      totalCount: parseInt(totalCount, 10),
      page: parseInt(get("x-page") ?? "1", 10),
      itemsPerPage: parseInt(get("x-items-per-page") ?? "20", 10),
    };
  }
}

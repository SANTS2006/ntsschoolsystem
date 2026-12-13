import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";

import { getActingSchool } from "./actingSchool";
import { getActiveRoleSlug } from "./activeRole";
import { currentPlatformKey } from "./schoolSlug";
import { markFailed, markOk, markRetrying, waitForOnline } from "./connection";

interface RetriableRequestConfig extends InternalAxiosRequestConfig {
  _retriedAfterRefresh?: boolean;
  _networkRetries?: number;
}

/** How long to wait before each retry of a request that failed because of the network (not because of a mistake). Jittered
 * so that many tabs recovering at once do not all knock at the same instant. */
const RETRY_DELAYS_MS = [900, 2200, 5000, 9000];

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export interface ApiErrorBody {
  success: false;
  message: string;
  code: string;
  errors: Array<{ field: string | null; message: string }>;
  /** Server log reference for this request — quoted in the message of unexpected (5xx) failures. */
  requestId?: string;
}

/** "date_of_birth" -> "Date of birth", "entries[0].section" -> "Entries 1 › Section". */
export function humanizeField(field: string): string {
  return field
    .split(".")
    .map((part) => {
      const match = part.match(/^([^[]*)(?:\[(\d+)\])?$/);
      const name = (match?.[1] ?? part).replace(/_/g, " ").trim();
      const label = name ? name.charAt(0).toUpperCase() + name.slice(1) : "Item";
      return match?.[2] !== undefined ? `${label} ${Number(match[2]) + 1}` : label;
    })
    .join(" › ");
}

const GENERIC_MESSAGES = new Set(["Validation failed.", "Request failed.", ""]);

/** Every problem the server reported, each prefixed with the field it belongs to, as one readable text. */
function describeErrors(errors: ApiErrorBody["errors"]): string {
  return errors
    .map((e) => {
      const text = e.message.trim();
      const sentence = /[.!?]$/.test(text) ? text : `${text}.`;
      return e.field && e.field !== "non_field_errors" ? `${humanizeField(e.field)}: ${sentence}` : sentence;
    })
    .join(" ");
}

function fullMessage(body: ApiErrorBody, status?: number): string {
  const errors = body.errors ?? [];
  let message = body.message ?? "";
  // Older/custom endpoints may still send only a generic headline with the details in `errors`.
  if (errors.length > 0 && GENERIC_MESSAGES.has(message.trim())) message = describeErrors(errors);
  if (!message.trim()) message = "The request failed.";
  if (status && status >= 500 && body.requestId && !message.includes(body.requestId)) {
    message = `${message} (Reference: ${body.requestId})`;
  }
  return message;
}

export class ApiError extends Error {
  code: string;
  errors: ApiErrorBody["errors"];
  status?: number;
  requestId?: string;

  constructor(body: ApiErrorBody, status?: number) {
    super(fullMessage(body, status));
    this.name = "ApiError";
    this.code = body.code;
    this.errors = body.errors ?? [];
    this.status = status;
    this.requestId = body.requestId;
  }
}

/** A clear explanation for a failure whose response wasn't the API's usual JSON error (a proxy page, an HTML 500, ...). */
function describeHttpFailure(status: number): string {
  switch (status) {
    case 400:
      return "The server rejected the request as invalid (error 400).";
    case 401:
      return "Your session has expired. Please sign in again (error 401).";
    case 403:
      return "You don't have permission to do this (error 403).";
    case 404:
      return "What you asked for could not be found — it may have been deleted or the link is wrong (error 404).";
    case 405:
      return "This action isn't allowed here (error 405).";
    case 408:
      return "The request took too long and was cancelled (error 408). Please try again.";
    case 409:
      return "This conflicts with a change someone else just made (error 409). Refresh and try again.";
    case 413:
      return "The upload is too large for the server to accept (error 413). Try a smaller file.";
    case 415:
      return "The file or data format isn't supported (error 415).";
    case 429:
      return "Too many requests in a short time (error 429). Please wait a moment and try again.";
    case 502:
    case 503:
    case 504:
      return `The server is temporarily unavailable or starting up (error ${status}). Please try again in a moment.`;
    default:
      return status >= 500
        ? `The server ran into a problem while handling this request (error ${status}). Please try again in a moment.`
        : `The request failed (error ${status}).`;
  }
}

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

const UNSAFE_METHODS = new Set(["post", "put", "patch", "delete"]);

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? "/api/v1",
  withCredentials: true, // send httpOnly access/refresh cookies
  // Never wait forever on a stalled connection: a request that hasn't answered in a minute fails with a clear
  // "timed out" error the page can show, instead of leaving a spinner (or a half-rendered page) hanging.
  // Uploads and exports that legitimately take longer set their own `timeout`.
  timeout: 60_000,
  // Deliberately no default Content-Type header: axios's own transformRequest already
  // infers "application/json" for a plain object body. Presetting "application/json" here
  // would make axios JSON.stringify a FormData body too (it checks the *existing*
  // Content-Type before deciding, not the data type) — silently breaking every multipart
  // file upload (Student.photo and any future one) rather than sending the file.
});

apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const method = (config.method ?? "get").toLowerCase();
  if (UNSAFE_METHODS.has(method)) {
    const csrfToken = readCookie("csrftoken");
    if (csrfToken) {
      config.headers.set("X-CSRFToken", csrfToken);
    }
    // One key per logical write, kept across retries: if a slow connection makes the same write arrive twice (a retry, a
    // double click), the server recognises it and does it once.
    if (!config.headers.has("Idempotency-Key")) config.headers.set("Idempotency-Key", newIdempotencyKey());
  }
  // Only ever honored server-side for an actual platform admin (see
  // apps.tenants.mixins.ACTING_SCHOOL_HEADER) — harmless to attach for anyone else.
  const actingSchool = getActingSchool();
  if (actingSchool) {
    config.headers.set("X-Acting-School", actingSchool.id);
  }
  // Which of their roles a multi-role person is working as; the server applies only that role's permissions.
  const activeRole = getActiveRoleSlug();
  if (activeRole) {
    config.headers.set("X-Active-Role", activeRole);
  }
  // On a Platform Admin address, every request carries its access key; the server refuses a platform
  // administrator's session without it (apps.platform_admin.access_keys). Same-origin only, never logged here.
  const platformKey = currentPlatformKey();
  if (platformKey) {
    config.headers.set("X-Platform-Access", platformKey);
  }
  return config;
});

// Endpoints that must never trigger (or be retried by) the refresh flow below —
// a 401 from login is "wrong password," not "session expired," and refresh
// retrying itself would recurse forever.
const AUTH_ENDPOINTS_EXCLUDED_FROM_REFRESH = ["/auth/login/", "/auth/refresh/", "/auth/logout/"];

// Multiple requests can 401 at once (e.g. several queries firing on page load
// with the same expired access token) — share one in-flight refresh instead of
// firing the refresh endpoint once per request.
let refreshPromise: Promise<void> | null = null;

function isExcludedFromRefresh(url?: string): boolean {
  return !!url && AUTH_ENDPOINTS_EXCLUDED_FROM_REFRESH.some((path) => url.includes(path));
}

/** Whether a failed request is worth sending again by itself: the network dropped, the server timed out or was starting
 * up, or is busy — never a validation or permission problem. Writes are only retried because they carry an idempotency key. */
function shouldRetryOnNetwork(error: AxiosError<ApiErrorBody>, config: RetriableRequestConfig): boolean {
  if (error.code === "ERR_CANCELED" || config.signal?.aborted) return false;
  if ((config._networkRetries ?? 0) >= RETRY_DELAYS_MS.length) return false;
  const method = (config.method ?? "get").toLowerCase();
  const safe = method === "get" || method === "head" || config.headers?.has?.("Idempotency-Key");
  if (!safe || isExcludedFromRefresh(config.url)) return false;
  const status = error.response?.status;
  if (!error.response) return true; // network error or timeout
  if (status === 502 || status === 503 || status === 504 || status === 429) return true;
  return status === 409 && error.response.data?.code === "REQUEST_IN_PROGRESS";
}

apiClient.interceptors.response.use(
  (response) => {
    markOk();
    return response;
  },
  async (error: AxiosError<ApiErrorBody>) => {
    const config = error.config as RetriableRequestConfig | undefined;

    if (config && shouldRetryOnNetwork(error, config)) {
      const attempt = config._networkRetries ?? 0;
      config._networkRetries = attempt + 1;
      markRetrying();
      const retryAfter = Number(error.response?.headers?.["retry-after"]);
      const base = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 10) * 1000 : RETRY_DELAYS_MS[attempt];
      await sleep(base * (0.75 + Math.random() * 0.5));
      await waitForOnline(20_000);
      return apiClient(config);
    }
    if (config && !error.response) markFailed();

    if (
      error.response?.status === 401 &&
      config &&
      !config._retriedAfterRefresh &&
      !isExcludedFromRefresh(config.url)
    ) {
      config._retriedAfterRefresh = true;
      try {
        refreshPromise ??= apiClient.post("/auth/refresh/").then(() => undefined).finally(() => {
          refreshPromise = null;
        });
        await refreshPromise;
        return apiClient(config);
      } catch {
        // Refresh itself failed (refresh token also expired/invalid) — fall through
        // to the normal error path below; ProtectedRoute reacts to the resulting
        // 401 on the `me` query by redirecting to /login.
      }
    }

    if (error.response?.data && typeof error.response.data === "object" && "success" in error.response.data) {
      return Promise.reject(new ApiError(error.response.data, error.response.status));
    }
    const timedOut = error.code === "ECONNABORTED" || error.code === "ETIMEDOUT";
    return Promise.reject(
      new ApiError(
        {
          success: false,
          message: timedOut
            ? "The server took too long to respond. Please try again."
            : error.response
              ? describeHttpFailure(error.response.status)
              : "Can't reach the server. Please check your internet connection.",
          code: timedOut ? "TIMEOUT" : error.response ? "SERVER_ERROR" : "NETWORK_ERROR",
          errors: [],
        },
        error.response?.status,
      ),
    );
  },
);

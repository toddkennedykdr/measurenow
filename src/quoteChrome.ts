/** Parents allowed to frame the quote and receive height and lead messages. Never '*'. */
export const LEAD_PARENT_ORIGINS = [
  'https://kanddroofingnc.com',
  'https://www.kanddroofingnc.com',
] as const;

const ORIGINS_ELEMENT_ID = 'measurenow-embed-origins';

export const LEAD_SUBMITTED_MESSAGE = { type: 'measurenow:lead-submitted' } as const;
export const HEIGHT_MESSAGE_TYPE = 'measurenow:height' as const;
export const PING_MESSAGE_TYPE = 'measurenow:ping' as const;
export const STEP_MESSAGE_TYPE = 'measurenow:step' as const;

export function isEmbedSearch(search: string): boolean {
  const query = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(query).get('embed') === '1';
}

/** True when this window is inside another window. A cross-origin parent throws, which still means framed. */
export function isFramedWindow(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
}

/** Standalone /quote shows the slim header and footer. Embed and any iframe do not. */
export function quoteShowsSiteChrome(search: string, framed = isFramedWindow()): boolean {
  return !(isEmbedSearch(search) || framed);
}

function isExactHttpsOrigin(value: string): boolean {
  if (!value.startsWith('https://')) return false;
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parentTargets(): string[] {
  const origins: string[] = [...LEAD_PARENT_ORIGINS];
  try {
    if (typeof document === 'undefined') return origins;
    const el = document.getElementById(ORIGINS_ELEMENT_ID);
    if (!el || !el.textContent) return origins;
    const parsed: unknown = JSON.parse(el.textContent);
    if (!Array.isArray(parsed)) return origins;
    for (const item of parsed) {
      if (typeof item === 'string' && isExactHttpsOrigin(item) && !origins.includes(item)) {
        origins.push(item);
      }
    }
    return origins;
  } catch {
    return [...LEAD_PARENT_ORIGINS];
  }
}

/** After a new lead is stored, tell a framing parent. No-op when this page is top-level. */
export function notifyParentLeadSubmitted(): void {
  if (!isFramedWindow()) return;
  for (const origin of parentTargets()) {
    window.parent.postMessage(LEAD_SUBMITTED_MESSAGE, origin);
  }
}

export function notifyParentStep(step: string): void {
  if (!isFramedWindow()) return;
  const message = { type: STEP_MESSAGE_TYPE, step };
  for (const origin of parentTargets()) {
    window.parent.postMessage(message, origin);
  }
}

/**
 * A framing parent can ask for the height again after it hydrates.
 * Reply only to that parent, and only with the height message.
 */
export function replyToParentPing(
  event: { origin: string; source: unknown; data: unknown },
  height: number,
  parent: { postMessage: (message: unknown, targetOrigin: string) => void } | null,
): boolean {
  if (!parent || event.source !== parent) return false;
  const data = event.data;
  if (!data || typeof data !== 'object' || (data as { type?: unknown }).type !== PING_MESSAGE_TYPE) return false;
  if (!parentTargets().includes(event.origin)) return false;
  parent.postMessage({ type: HEIGHT_MESSAGE_TYPE, height }, event.origin);
  return true;
}

/** Tell a framing parent how tall this document is. No-op when this page is top-level. */
export function notifyParentHeight(height: number): void {
  if (!isFramedWindow()) return;
  const message = { type: HEIGHT_MESSAGE_TYPE, height };
  for (const origin of parentTargets()) {
    window.parent.postMessage(message, origin);
  }
}

export function postDocumentHeight(): void {
  if (typeof document === 'undefined') return;
  notifyParentHeight(document.documentElement.scrollHeight);
}

/**
 * Post the document height on bind, on resize, when fonts finish,
 * and in reply to measurenow:ping. Call again on each step change.
 */
export function bindQuoteFrameMessaging(): () => void {
  if (!isFramedWindow() || typeof document === 'undefined') return () => {};
  const root = document.documentElement;
  const post = () => notifyParentHeight(root.scrollHeight);
  post();
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => post());
    observer.observe(root);
  }
  const onResize = () => post();
  const onPing = (event: MessageEvent) => {
    replyToParentPing(event, root.scrollHeight, window.parent);
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('message', onPing);
  let cancelled = false;
  const ready = document.fonts?.ready;
  if (ready && typeof ready.then === 'function') {
    ready.then(() => {
      if (!cancelled) post();
    }, () => undefined);
  }
  return () => {
    cancelled = true;
    observer?.disconnect();
    window.removeEventListener('resize', onResize);
    window.removeEventListener('message', onPing);
  };
}

export function applyQuoteDocumentMode(embedded: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('kq-embed', embedded);
  document.body.classList.toggle('kq-embed', embedded);
  document.documentElement.classList.toggle('kq-standalone', !embedded);
  document.body.classList.toggle('kq-standalone', !embedded);
}

export function clearQuoteDocumentMode(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('kq-embed', 'kq-standalone');
  document.body.classList.remove('kq-embed', 'kq-standalone');
}

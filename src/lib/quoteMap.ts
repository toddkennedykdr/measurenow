/** Maps JavaScript only. No Places library and no autocomplete endpoint. */
export function mapsScriptUrl(apiKey: string): string {
  return `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
}

export function mapGestureHandling(isMobile: boolean): 'cooperative' | 'greedy' {
  return isMobile ? 'cooperative' : 'greedy';
}

export function prefersMobileMap(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(max-width: 639px)').matches;
}

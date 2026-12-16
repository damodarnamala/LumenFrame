/*
 * Thin wrapper around webOS Luna bus calls and the local service.
 * Works in a plain browser too (calls simply resolve as unavailable).
 */

export const SERVICE_ID = 'com.lumenframe.slideshow.service';
export const LOCAL_BASE = 'http://127.0.0.1:8765';

const hasWebOS = () => typeof window !== 'undefined' && !!window.webOS && !!window.webOS.service;

export function luna(uri, params = {}) {
  return new Promise((resolve) => {
    if (!hasWebOS()) return resolve({ returnValue: false, errorText: 'not on webOS' });
    try {
      window.webOS.service.request(uri, {
        parameters: params,
        onSuccess: (r) => resolve(r),
        onFailure: (r) => resolve({ returnValue: false, ...r }),
      });
    } catch (e) {
      resolve({ returnValue: false, errorText: String(e) });
    }
  });
}

/* Keep the screen awake while the slideshow plays. */
export function setKeepScreenOn(on) {
  return luna('luna://com.webos.service.tvpower/power/setKeepScreenOn', { keepScreenOn: !!on });
}

/* Sleep timer end. */
export function turnOffTv() {
  return luna('luna://com.webos.service.tvpower/power/turnOff', { reason: 'lumenframe-sleep-timer' });
}

/* Keep the service alive while the UI is open. */
export function subscribeHeartbeat(onStatus) {
  if (!hasWebOS()) return () => {};
  const req = window.webOS.service.request(`luna://${SERVICE_ID}/heartbeat`, {
    parameters: { subscribe: true },
    onSuccess: (r) => r && r.status && onStatus && onStatus(r.status),
    onFailure: () => {},
  });
  return () => { try { req.cancel(); } catch (e) { /* ignore */ } };
}

/* Local REST access. The TV's own UI is loopback, so no key is needed. */
export async function localApi(path, opts = {}) {
  const res = await fetch(LOCAL_BASE + path, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  return res.json();
}

export function mediaUrl(file) {
  return `${LOCAL_BASE}/media/${file}`;
}

export function openLocalEvents(onLibrary) {
  if (!window.EventSource) return () => {};
  const es = new EventSource(`${LOCAL_BASE}/events`);
  es.addEventListener('library', (ev) => {
    try { onLibrary(JSON.parse(ev.data)); } catch (e) { /* ignore */ }
  });
  return () => es.close();
}

/* Read the photo file bytes and classify portrait/landscape from its header. */
export function probeImageSize(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

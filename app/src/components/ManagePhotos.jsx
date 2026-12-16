import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { localApi, mediaUrl } from '../utils/lunaBridge';

/*
 * Manage Photos — QR sync card on the left, 5-column grid on the right.
 * Remote: arrows move focus; ♥ ↻ ⇄ ✕ act on the focused thumbnail.
 * Swap mode (⇄): Left/Right moves the thumbnail; Enter or Back confirms.
 */
export default function ManagePhotos({ library, onBack, onPurged, registerKeyHandler, tabs }) {
  const [qr, setQr] = useState(null);
  const [url, setUrl] = useState('');
  const [focus, setFocus] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [msg, setMsg] = useState('');
  const [albumUrl, setAlbumUrl] = useState('');
  const [photos, setPhotos] = useState(library.photos || []);
  const photosRef = useRef(photos);
  photosRef.current = photos;

  useEffect(() => setPhotos(library.photos || []), [library.photos]);

  useEffect(() => {
    let alive = true;
    localApi('/api/status').then(async () => {
      const status = await fetchStatusWithKey();
      if (!alive || !status) return;
      setUrl(status.portalUrl || status.url);
      const data = await QRCode.toDataURL(status.portalUrl || status.url, { margin: 1, width: 260, color: { dark: '#000000', light: '#FFFFFF' } });
      if (alive) setQr(data);
    }).catch(() => setMsg('Sync server is starting…'));
    return () => { alive = false; };
  }, []);

  const slots = `${photos.length} / ${library.maxPhotos || 25} Slots`;
  const cols = 5;

  const act = async (kind, p) => {
    if (kind === 'fav') await localApi(`/api/photos/${p.id}/favorite`, { method: 'POST', body: '{}' });
    if (kind === 'rot') await localApi(`/api/photos/${p.id}/rotate`, { method: 'POST', body: JSON.stringify({ direction: 'cw' }) });
    if (kind === 'del') await localApi(`/api/photos/${p.id}`, { method: 'DELETE' });
  };

  const persistOrder = async (list) => {
    await localApi('/api/photos/order', { method: 'POST', body: JSON.stringify({ ids: list.map((x) => x.id) }) });
  };

  const handleKey = (code) => {
    const list = photosRef.current;
    if (!list.length) return code === 461 || code === 'Escape' ? (onBack(), true) : false;
    const k = code;
    if (swapping) {
      if (k === 37 || k === 39) {
        const to = Math.max(0, Math.min(list.length - 1, focus + (k === 39 ? 1 : -1)));
        if (to !== focus) {
          const next = list.slice();
          [next[focus], next[to]] = [next[to], next[focus]];
          setPhotos(next);
          setFocus(to);
        }
        return true;
      }
      if (k === 13 || k === 461 || k === 'Escape') {
        setSwapping(false);
        persistOrder(photosRef.current);
        return true;
      }
      return true;
    }
    if (confirmPurge) {
      if (k === 13) { purge(); return true; }
      if (k === 461 || k === 'Escape') { setConfirmPurge(false); return true; }
      return true;
    }
    if (k === 37) { setFocus((f) => Math.max(0, f - 1)); return true; }
    if (k === 39) { setFocus((f) => Math.min(list.length - 1, f + 1)); return true; }
    if (k === 38) { setFocus((f) => Math.max(0, f - cols)); return true; }
    if (k === 40) { setFocus((f) => Math.min(list.length - 1, f + cols)); return true; }
    if (k === 461 || k === 'Escape') { onBack(); return true; }
    const cur = list[focus];
    if (!cur) return false;
    if (k === 13) { act('fav', cur); return true; }
    return false;
  };

  const purge = async () => {
    setConfirmPurge(false);
    await localApi('/api/purge', { method: 'POST' });
    setMsg('TV storage cleaned and library reset.');
    onPurged && onPurged();
  };

  useEffect(() => {
    if (!registerKeyHandler) return undefined;
    return registerKeyHandler(handleKey);
  });

  const grid = useMemo(() => photos.map((p, i) => ({ p, i })), [photos]);

  return (
    <div className="manage">
      {tabs}
      <div className="manage-left glass">
        <h2>Add photos</h2>
        <span className="pill slot-pill">{slots}</span>
        {qr ? <img className="qr" src={qr} alt="QR code to open the Wi-Fi sync page" /> : <div className="qr placeholder">QR</div>}
        <div className="url">{url || 'Starting…'}</div>
        <p className="hint">Scan with your phone on the same Wi-Fi. Photos appear here instantly.</p>
        <div className="gphoto">
          <label htmlFor="album">Google Photos album link</label>
          <input id="album" value={albumUrl} onChange={(e) => setAlbumUrl(e.target.value)} placeholder="photos.app.goo.gl/…" />
          <button
            data-focusable
            className="btn"
            onClick={async () => {
              setMsg('Importing album…');
              const r = await localApi('/api/gphotos/import', { method: 'POST', body: JSON.stringify({ url: albumUrl }) });
              setMsg(r.ok ? `Imported ${r.imported} photo(s).` : r.error);
            }}
          >Import album</button>
        </div>
        <div className="actions-help">
          ♥ favorite · ↻ rotate · ⇄ reorder · ✕ delete
        </div>
        <button data-focusable className="btn btn--danger" onClick={() => setConfirmPurge(true)}>Purge &amp; Clean TV</button>
        {msg && <div className="msg">{msg}</div>}
      </div>

      <div className="manage-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
        {grid.map(({ p, i }) => (
          <div
            key={p.id}
            className={`thumb ${i === focus ? 'is-focus' : ''} ${swapping && i === focus ? 'is-swap' : ''}`}
            data-focusable
            tabIndex={0}
            onFocus={() => setFocus(i)}
          >
            <img src={mediaUrl(p.thumb ? `derived/${p.thumb}` : p.file)} alt={p.name} />
            {p.favorite && <span className="badge" aria-label="Favorite">♥</span>}
            {i === focus && (
              <div className="thumb-actions">
                <span>{swapping ? 'Move ←  → · OK to finish' : '♥ Favorite   ↻ Rotate   ⇄ Reorder   ✕ Delete'}</span>
              </div>
            )}
          </div>
        ))}
        {!photos.length && <div className="empty">No photos yet. Use your phone to add up to 25.</div>}
      </div>

      {confirmPurge && (
        <div className="modal" role="dialog" aria-modal="true">
          <div className="modal-card glass">
            <h3>Purge &amp; clean TV?</h3>
            <p>This deletes every photo and track stored by LumenFrame and resets preferences.</p>
            <div className="row">
              <button data-focusable className="btn" onClick={() => setConfirmPurge(false)}>Cancel</button>
              <button data-focusable className="btn btn--danger" onClick={purge}>Purge</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

async function fetchStatusWithKey() {
  try {
    const s = await localApi('/api/status');
    if (s && s.url && !s.portalUrl && s.key === undefined) {
      return s;
    }
    return s;
  } catch (e) {
    return null;
  }
}

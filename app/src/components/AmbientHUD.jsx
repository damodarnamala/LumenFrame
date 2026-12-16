import React, { useEffect, useState } from 'react';

/* Night dimming: 22:00–06:00 warms and dims the frame. */
export function isNightNow(date = new Date()) {
  const h = date.getHours();
  return h >= 22 || h < 6;
}

export default function AmbientHUD({ visible, nightMode, photo }) {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(id);
  }, []);

  if (!visible) return null;
  const night = nightMode === 'auto' ? isNightNow(now) : false;
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const date = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  const taken = photo && photo.takenAt ? new Date(photo.takenAt).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : null;

  return (
    <>
      {night && <div className="night-dim" aria-hidden="true" />}
      <div className="hud-bottom-left" aria-live="polite">
        {photo && photo.name && <div className="hud-title">{photo.name}</div>}
        {photo && (taken || photo.source) && (
          <div className="pill">{[taken, sourceLabel(photo.source)].filter(Boolean).join(' · ')}</div>
        )}
      </div>
      <div className="hud-bottom-right">
        <div className="hud-clock">{time}</div>
        <div className="pill">{date}</div>
      </div>
    </>
  );
}

function sourceLabel(src) {
  return { wifi: 'Wi-Fi', usb: 'USB', gphotos: 'Google Photos' }[src] || null;
}

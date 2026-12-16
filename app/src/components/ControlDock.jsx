import React from 'react';

/*
 * Frosted-glass control dock. Every control is focusable with the D-pad.
 * Props are plain values and callbacks; the dock holds no state of its own.
 */
export default function ControlDock({
  open,
  shuffle,
  onToggleShuffle,
  sleepMinutes,
  onSleepChange,
  sleepRemaining,
  audioMuted,
  onToggleMute,
  hasTrack,
  hudVisible,
  onToggleHud,
  onManage,
  nightMode,
  onToggleNight,
}) {
  if (!open) return null;
  const sleepOptions = ['off', 30, 60, 120];
  return (
    <div className="dock" role="toolbar" aria-label="Slideshow controls">
      <button data-focusable className="btn" onClick={onToggleShuffle} aria-pressed={shuffle}>
        {shuffle ? 'Shuffle: On' : 'Shuffle: Sequential'}
      </button>
      <button data-focusable className="btn" onClick={onToggleHud} aria-pressed={hudVisible}>
        {hudVisible ? 'Clock: On' : 'Clock: Off'}
      </button>
      <button data-focusable className="btn" onClick={onToggleNight} aria-pressed={nightMode === 'auto'}>
        {nightMode === 'auto' ? 'Night dim: Auto' : 'Night dim: Off'}
      </button>
      <button data-focusable className="btn" onClick={onToggleMute} disabled={!hasTrack} aria-pressed={audioMuted}>
        {audioMuted ? 'Sound: Muted' : 'Sound: On'}
      </button>
      <label className="dock-select">
        Sleep
        <select
          data-focusable
          value={String(sleepMinutes)}
          onChange={(e) => onSleepChange(e.target.value === 'off' ? 'off' : Number(e.target.value))}
        >
          {sleepOptions.map((o) => (
            <option key={o} value={String(o)}>{o === 'off' ? 'Off' : `${o}m`}</option>
          ))}
        </select>
      </label>
      {sleepRemaining != null && <span className="pill">Sleep in {sleepRemaining}</span>}
      <button data-focusable className="btn btn--primary" onClick={onManage}>Photos</button>
    </div>
  );
}

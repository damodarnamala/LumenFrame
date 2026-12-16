import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Player } from '@remotion/player';
import { SlideshowComp } from './remotion/SlideshowComp';
import { TRANSITIONS, FPS } from './remotion/hyperframes';
import { ShuffleQueue } from './utils/shuffleEngine';
import { localApi, openLocalEvents, setKeepScreenOn, turnOffTv, subscribeHeartbeat, mediaUrl } from './utils/lunaBridge';
import AmbientHUD from './components/AmbientHUD';
import ControlDock from './components/ControlDock';
import ManagePhotos from './components/ManagePhotos';
import TabBar from './components/TabBar';

const SLIDE_SECONDS = 9;
const TRANS_SECONDS = 2;
const SLIDE_FRAMES = SLIDE_SECONDS * FPS;
const TRANS_FRAMES = TRANS_SECONDS * FPS;
const PREF_KEY = 'lumenframe.prefs.v1';
const MAX_PHOTOS = 25;

const defaultPrefs = {
  shuffle: true,
  randomizeMotion: true,
  transition: 'kenburns',
  hud: true,
  nightMode: 'auto',
  sleepMinutes: 'off',
  muted: false,
};

function loadPrefs() {
  try { return { ...defaultPrefs, ...JSON.parse(localStorage.getItem(PREF_KEY) || '{}') }; } catch (e) { return defaultPrefs; }
}
function savePrefs(p) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch (e) { /* storage may be unavailable */ }
}

export default function App() {
  const [view, setView] = useState('slideshow'); // 'slideshow' | 'manage'
  const [library, setLibrary] = useState({ photos: [], tracks: [], activeTrackId: null, maxPhotos: MAX_PHOTOS });
  const [prefs, setPrefs] = useState(loadPrefs);
  const [dockOpen, setDockOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [index, setIndex] = useState(0);
  const [sleepLeft, setSleepLeft] = useState(null);
  const queueRef = useRef(null);
  const lastTransRef = useRef(null);
  const [queueVersion, setQueueVersion] = useState(0);
  const audioRef = useRef(null);
  const keyHandlerRef = useRef(null);

  // --- library sync ---------------------------------------------------------
  useEffect(() => {
    let alive = true;
    localApi('/api/library').then((lib) => { if (alive && lib && lib.photos) setLibrary(lib); }).catch(() => {});
    const close = openLocalEvents((lib) => setLibrary(lib));
    const stopHb = subscribeHeartbeat(() => {});
    return () => { alive = false; close(); stopHb(); };
  }, []);

  // --- queue management -----------------------------------------------------
  const ordered = library.photos;
  useEffect(() => {
    if (!queueRef.current) queueRef.current = new ShuffleQueue({ shuffle: prefs.shuffle, photos: ordered });
    else queueRef.current.rebuild(ordered, { keepCursor: true });
    queueRef.current.setShuffle(prefs.shuffle);
    setQueueVersion((v) => v + 1);
  }, [ordered, prefs.shuffle]);

  const slides = React.useMemo(() => {
    const q = queueRef.current;
    if (!q) return [];
    return q.queue.map((id) => library.photos.find((p) => p.id === id)).filter(Boolean);
  }, [queueVersion, library.photos]);

  // --- slideshow clock: advance one slide every SLIDE_SECONDS -----------------
  useEffect(() => {
    if (view !== 'slideshow' || paused || slides.length === 0) return undefined;
    const id = setInterval(() => advance(1), SLIDE_SECONDS * 1000);
    return () => clearInterval(id);
  }, [view, paused, slides.length]);

  const advance = useCallback((dir) => {
    const q = queueRef.current;
    if (!q) return;
    if (dir > 0) q.next(); else q.prev();
    setIndex(q.cursor);
    setQueueVersion((v) => v + 1);
  }, []);

  // --- transition choice: randomize avoids repeats ---------------------------
  const transition = (() => {
    if (!prefs.randomizeMotion) return prefs.transition;
    const pool = TRANSITIONS.filter((t) => t !== lastTransRef.current);
    const pick = pool[(index * 7 + 3) % pool.length];
    return pick;
  })();
  useEffect(() => { lastTransRef.current = transition; }, [transition]);

  // --- portrait diptych pairs -----------------------------------------------
  const pairs = {};
  for (let i = 0; i < slides.length - 1; i++) {
    if (slides[i].orientation === 'portrait' && slides[i + 1].orientation === 'portrait') {
      pairs[i] = true;
    }
  }

  // --- TV power & audio -----------------------------------------------------
  useEffect(() => {
    if (view === 'slideshow' && !paused && slides.length) setKeepScreenOn(true);
    else setKeepScreenOn(false);
  }, [view, paused, slides.length]);

  useEffect(() => {
    if (sleepLeft == null) return undefined;
    if (sleepLeft <= 0) { turnOffTv(); setSleepLeft(null); return undefined; }
    const id = setTimeout(() => setSleepLeft((s) => (s == null ? null : s - 1)), 60000);
    return () => clearTimeout(id);
  }, [sleepLeft]);

  useEffect(() => {
    if (prefs.sleepMinutes === 'off') { setSleepLeft(null); return; }
    setSleepLeft(Number(prefs.sleepMinutes));
  }, [prefs.sleepMinutes]);

  const activeTrack = library.tracks.find((t) => t.id === library.activeTrackId) || null;
  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    a.volume = 0.35;
    a.muted = prefs.muted;
    if (activeTrack && view === 'slideshow' && !paused) a.play().catch(() => {});
    else a.pause();
  }, [activeTrack, prefs.muted, view, paused]);

  // --- prefs ---------------------------------------------------------------
  const updatePrefs = (patch) => setPrefs((p) => {
    const next = { ...p, ...patch };
    savePrefs(next);
    return next;
  });

  // --- remote keymap --------------------------------------------------------
  useEffect(() => {
    const onKey = (e) => {
      const code = e.keyCode || e.which;
      if (view === 'manage' && keyHandlerRef.current && keyHandlerRef.current(code)) {
        e.preventDefault();
        return;
      }
      if (view !== 'slideshow') return;
      if (code === 37) { advance(-1); e.preventDefault(); }
      else if (code === 39) { advance(1); e.preventDefault(); }
      else if (code === 13) { setPaused((p) => !p); e.preventDefault(); }
      else if (code === 38 || code === 40 || code === 457) { setDockOpen((d) => !d); e.preventDefault(); }
      else if (code === 461 || e.key === 'Escape') {
        if (dockOpen) setDockOpen(false);
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, dockOpen, advance]);

  const registerKeyHandler = useCallback((fn) => {
    keyHandlerRef.current = fn;
    return () => { if (keyHandlerRef.current === fn) keyHandlerRef.current = null; };
  }, []);

  const currentPhoto = slides[queueRef.current ? queueRef.current.cursor % Math.max(1, slides.length) : 0] || null;
  const nextIndex = (index + 1) % Math.max(1, slides.length);
  const transFrames = TRANS_FRAMES;
  const slideFrames = SLIDE_FRAMES;

  const compSlides = slides.map((p) => ({
    id: p.id,
    src: mediaUrl(p.file),
    orientation: p.orientation,
    color: p.color,
  }));

  return (
    <div className="app-root">
      {view !== 'manage' && compSlides.length > 0 && (
        <TabBar value="slideshow" onChange={(v) => v === 'manage' && setView('manage')} tabs={[{ id: 'slideshow', label: 'Slideshow' }, { id: 'manage', label: 'Photos' }]} />
      )}
      {view === 'manage' ? (
        <ManagePhotos
          library={library}
          registerKeyHandler={registerKeyHandler}
          onBack={() => setView('slideshow')}
          tabs={<TabBar value="manage" onChange={(v) => v === 'slideshow' && setView('slideshow')} tabs={[{ id: 'slideshow', label: 'Slideshow' }, { id: 'manage', label: 'Photos' }]} />}
          onPurged={() => { queueRef.current = null; setIndex(0); }}
        />
      ) : (
        <div className="stage">
          {compSlides.length === 0 ? (
            <div className="empty-state glass">
              <h1>LumenFrame</h1>
              <p>Up to {MAX_PHOTOS} photos from your phone, a USB drive or a Google Photos album, shown as a cinematic slideshow.</p>
              <button className="btn btn--primary" data-focusable onClick={() => setView('manage')}>Add photos</button>
            </div>
          ) : (
            <Player
              component={SlideshowComp}
              durationInFrames={slideFrames}
              compositionWidth={1920}
              compositionHeight={1080}
              fps={FPS}
              style={{ width: '100%', height: '100%' }}
              controls={false}
              loop
              autoPlay={!paused}
              inputProps={{
                slides: compSlides,
                index: index % compSlides.length,
                nextIndex,
                slideFrames,
                transFrames,
                transition,
                pairs,
              }}
            />
          )}
          <AmbientHUD visible={prefs.hud} nightMode={prefs.nightMode} photo={currentPhoto} />
          {paused && <div className="pause-badge">Paused</div>}
          <ControlDock
            open={dockOpen}
            shuffle={prefs.shuffle}
            onToggleShuffle={() => updatePrefs({ shuffle: !prefs.shuffle })}
            sleepMinutes={prefs.sleepMinutes}
            onSleepChange={(v) => updatePrefs({ sleepMinutes: v })}
            sleepRemaining={sleepLeft != null ? `${sleepLeft}m` : null}
            audioMuted={prefs.muted}
            onToggleMute={() => updatePrefs({ muted: !prefs.muted })}
            hasTrack={!!activeTrack}
            hudVisible={prefs.hud}
            onToggleHud={() => updatePrefs({ hud: !prefs.hud })}
            onManage={() => { setDockOpen(false); setView('manage'); }}
            nightMode={prefs.nightMode}
            onToggleNight={() => updatePrefs({ nightMode: prefs.nightMode === 'auto' ? 'off' : 'auto' })}
          />
        </div>
      )}
      <audio ref={audioRef} loop src={activeTrack ? mediaUrl(activeTrack.file) : undefined} />
    </div>
  );
}

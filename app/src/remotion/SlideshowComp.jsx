import React from 'react';
import { AbsoluteFill, Img, interpolate, useCurrentFrame } from 'remotion';
import { transitionStyles, kenBurnsTransform, hashSeed, FPS } from './hyperframes';

/*
 * Slide composition. Each slide holds `slideFrames` frames of still hold,
 * and the last `transFrames` frames blend into the next slide.
 * props.slides: [{ id, src, orientation, color, transition }]
 * props.pairs:  Map of index -> true when slide i and i+1 form a diptych
 */

export const SlideshowComp = ({ slides, index, slideFrames, transFrames, nextIndex, transition, pairs }) => {
  const frame = useCurrentFrame();
  const cur = slides[index];
  const nxt = slides[nextIndex];
  if (!cur) return <AbsoluteFill style={{ background: '#0B0D12' }} />;

  const inTrans = nxt && frame >= slideFrames - transFrames;
  const t = inTrans ? (frame - (slideFrames - transFrames)) / transFrames : 0;
  const seed = hashSeed(cur.id);

  if (!inTrans) {
    const hold = frame / Math.max(1, slideFrames);
    const style = { transform: kenBurnsTransform(seed, hold), willChange: 'transform' };
    return (
      <AbsoluteFill style={{ background: '#0B0D12' }}>
        <Backdrop src={cur.src} color={cur.color} />
        <Photo src={cur.src} orientation={cur.orientation} style={style} />
      </AbsoluteFill>
    );
  }

  const styles = transitionStyles(transition, Math.min(1, Math.max(0, t)), seed);
  const isPair = pairs && pairs[index];
  return (
    <AbsoluteFill style={{ background: '#0B0D12' }}>
      <Backdrop src={cur.src} color={cur.color} />
      <AbsoluteFill style={{ ...styles.out }}>
        <Photo src={cur.src} orientation={cur.orientation} />
      </AbsoluteFill>
      <AbsoluteFill style={{ ...styles.inc }}>
        <Photo src={nxt.src} orientation={nxt.orientation} />
      </AbsoluteFill>
      {isPair ? null : null}
    </AbsoluteFill>
  );
};

/* Blurred, saturated ambient backdrop sampled from the photo's dominant color. */
const Backdrop = ({ src, color }) => (
  <AbsoluteFill style={{ overflow: 'hidden' }}>
    <Img
      src={src}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        filter: 'blur(60px) saturate(1.6)',
        transform: 'scale(1.2) translate3d(0,0,0)',
        opacity: 0.55,
        background: color || '#141822',
      }}
    />
    <AbsoluteFill style={{ background: 'rgba(11,13,18,0.35)' }} />
  </AbsoluteFill>
);

/* Single photo, centered, rounded, and never cropped. */
export const Photo = ({ src, orientation, style }) => (
  <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', ...style }}>
    <Img
      src={src}
      style={{
        maxWidth: orientation === 'portrait' ? '60%' : '92%',
        maxHeight: '92%',
        objectFit: 'contain',
        borderRadius: 14,
        boxShadow: '0 30px 80px rgba(0,0,0,0.55)',
      }}
    />
  </AbsoluteFill>
);

/* Two portrait photos side by side over a blurred backdrop. */
export const Diptych = ({ left, right }) => (
  <AbsoluteFill style={{ background: '#0B0D12' }}>
    <Backdrop src={left.src} color={left.color} />
    <AbsoluteFill style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 40 }}>
      <Img src={left.src} style={diptychImg} />
      <Img src={right.src} style={diptychImg} />
    </AbsoluteFill>
  </AbsoluteFill>
);

const diptychImg = {
  height: '86%',
  width: 'auto',
  maxWidth: '44%',
  objectFit: 'contain',
  borderRadius: 14,
  boxShadow: '0 30px 80px rgba(0,0,0,0.55)',
};

export const SLIDE_FPS = FPS;
export { interpolate, useCurrentFrame };

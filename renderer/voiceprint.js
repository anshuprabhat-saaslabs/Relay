'use strict';

/**
 * Voiceprint — a waveform whose bars resolve into letterforms.
 *
 * Vanilla port of the LiveFlow landing page's hero animation
 * (src/landing/animations/VoiceprintHeadline.tsx), with two differences that
 * the app context forces:
 *
 *  - It loops. The landing page deliberately plays once, on the reasoning that
 *    a headline which keeps dissolving is hostile to anyone trying to read it.
 *    Here the settled state is held long enough to read before it returns to
 *    sound, so the loop reads as a heartbeat rather than a stutter.
 *  - Colours come from CSS custom properties rather than constants, so it
 *    tracks the app's light/dark appearance.
 *
 * The canvas is decorative; callers are expected to keep the real text in the
 * DOM for screen readers.
 */

/** Waveform columns the particles depart from. */
const BARS = 72;
/**
 * Hard cap on particles — sampling density adapts to stay under it. Higher
 * than the landing page's budget because this canvas is much smaller: at the
 * same step, a 490px box yields type that reads as stipple rather than as
 * letterforms.
 */
const MAX_PARTICLES = 4200;

/** Loop phases, in seconds. */
const WAVE = 0.85;
const MORPH_IN = 1.3;
const HOLD = 2.9;
const MORPH_OUT = 1.0;
const CYCLE = WAVE + MORPH_IN + HOLD + MORPH_OUT;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** '#rrggbb' or 'rgb(...)' → [r,g,b]; falls back to mid-grey. */
function toRgb(value) {
  const text = String(value || '').trim();
  const hex = text.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const fn = text.match(/rgba?\(([^)]+)\)/i);
  if (fn) {
    const parts = fn[1].split(',').map((p) => parseFloat(p));
    if (parts.length >= 3) return [parts[0], parts[1], parts[2]];
  }
  return [120, 120, 120];
}

function readPalette(el) {
  const style = getComputedStyle(el);
  return {
    ink: toRgb(style.getPropertyValue('--ink')),
    accent: toRgb(style.getPropertyValue('--accent')),
  };
}

function fontFor(size, italic) {
  // System font: no webfont to wait on, and it matches the rest of the app.
  return `${italic ? 'italic ' : ''}600 ${size}px -apple-system, BlinkMacSystemFont, "SF Pro Display", sans-serif`;
}

/**
 * Rasterise the lines offscreen and read back their ink pixels.
 *
 * Sampling real glyphs rather than hand-placing dots is what keeps the settled
 * state indistinguishable from set type.
 */
function sampleText(lines, w, h) {
  const off = document.createElement('canvas');
  const ctx = off.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { points: [], fontSize: 0 };

  off.width = Math.max(1, Math.round(w));
  off.height = Math.max(1, Math.round(h));

  // Auto-fit so the morph can never clip on a narrow window.
  let fontSize = Math.min(w * 0.135, 64);
  for (let i = 0; i < 12; i += 1) {
    let widest = 0;
    lines.forEach((line, li) => {
      ctx.font = fontFor(fontSize, li === lines.length - 1);
      widest = Math.max(widest, ctx.measureText(line).width);
    });
    if (widest <= w * 0.94) break;
    fontSize *= (w * 0.94) / widest;
  }

  const lineHeight = fontSize * 1.06;
  const startY = off.height / 2 - ((lines.length - 1) * lineHeight) / 2;

  ctx.fillStyle = '#000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, li) => {
    ctx.font = fontFor(fontSize, li === lines.length - 1);
    ctx.fillText(line, off.width / 2, startY + li * lineHeight);
  });

  const data = ctx.getImageData(0, 0, off.width, off.height).data;

  const collect = (step) => {
    const pts = [];
    for (let y = 0; y < off.height; y += step) {
      for (let x = 0; x < off.width; x += step) {
        if (data[(y * off.width + x) * 4 + 3] > 130) {
          const line = Math.min(
            lines.length - 1,
            Math.max(0, Math.round((y - startY) / lineHeight))
          );
          pts.push({ x, y, line });
        }
      }
    }
    return pts;
  };

  let step = 2;
  let raw = collect(step);
  while (raw.length > MAX_PARTICLES && step < 9) {
    step += 1;
    raw = collect(step);
  }

  const points = raw.map((p, i) => ({
    tx: p.x,
    ty: p.y,
    line: p.line,
    bar: i % BARS,
    seed: Math.random(),
  }));

  // Marks are sized off the step so they tile at rest instead of leaving the
  // glyphs looking perforated.
  return { points, fontSize, mark: step * 0.85 };
}

/**
 * @param {HTMLElement} host element the canvas fills; palette is read from it
 * @param {{ lines?: string[], mode?: 'loop'|'wave', amplitude?: number }} opts
 * @returns {{ destroy: () => void }}
 */
export function createVoiceprint(host, opts = {}) {
  const { lines = [], mode = 'loop', amplitude = 0.33 } = opts;

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  host.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return { destroy: () => canvas.remove() };

  let width = 0;
  let height = 0;
  let sample = { points: [], fontSize: 0, mark: 1.7 };
  let palette = readPalette(host);
  let raf = 0;
  let startedAt = 0;
  let disposed = false;

  const measure = () => {
    const rect = host.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = rect.width;
    height = rect.height;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    palette = readPalette(host);
    if (mode === 'loop' && lines.length) sample = sampleText(lines, width, height);
  };

  /** Bar height envelope — three detuned sines so it never visibly repeats. */
  const envelope = (t, bar) =>
    0.44 * Math.sin(t * 2.0 + bar * 0.33) +
    0.33 * Math.sin(t * 3.6 - bar * 0.21) +
    0.23 * Math.sin(t * 1.25 + bar * 0.58);

  /** Bars only — used on secondary screens and as the reduced-motion resting state. */
  const drawWave = (t) => {
    ctx.clearRect(0, 0, width, height);
    const cy = height / 2;
    const barW = width / BARS;
    const amp = height * 0.46;
    const [r, g, b] = palette.accent;

    ctx.fillStyle = `rgba(${r},${g},${b},0.55)`;
    ctx.beginPath();
    for (let i = 0; i < BARS; i += 1) {
      // Wide dynamic range so it reads as a voice rather than a dashed rule.
      const h = Math.max(2, amp * (0.12 + 0.88 * Math.abs(envelope(t, i))));
      ctx.rect(barW * (i + 0.5) - 1.1, cy - h / 2, 2.2, h);
    }
    ctx.fill();
  };

  const drawMorph = (t) => {
    // Sound → type → back, forever. The hold is the long phase so the words
    // are readable rather than glimpsed.
    const c = t % CYCLE;
    let base;
    if (c < WAVE) base = 0;
    else if (c < WAVE + MORPH_IN) base = easeInOut((c - WAVE) / MORPH_IN);
    else if (c < WAVE + MORPH_IN + HOLD) base = 1;
    else base = 1 - easeInOut((c - WAVE - MORPH_IN - HOLD) / MORPH_OUT);

    ctx.clearRect(0, 0, width, height);

    const cy = height / 2;
    const barW = width / BARS;
    const amp = height * amplitude;
    // The meter quiets to a hum once the words have landed.
    const energy = base >= 1 ? 0.34 : 1;

    // Batch by colour: one fill per group beats thousands of fill calls.
    const groups = {};

    for (const p of sample.points) {
      const bx = barW * (p.bar + 0.5);
      const barH = amp * (0.3 + 0.7 * Math.abs(envelope(t, p.bar))) * energy;
      const by = cy + (p.seed - 0.5) * 2 * barH;

      const m = clamp01(base);
      const x = bx + (p.tx - bx) * m;
      const y = by + (p.ty - by) * m;

      // Interpolating the mark's *shape* — stroke stretching down to a dot —
      // is what sells the morph. Moving position alone just looks like a slide.
      const w = sample.mark;
      const len = w + (1 - m) * 8;
      const key = m > 0.6 ? p.line : -1;
      (groups[key] ??= []).push([x - w / 2, y - len / 2, w, len]);
    }

    for (const key in groups) {
      const k = Number(key);
      const settled = k >= 0;
      const colour =
        settled && k === lines.length - 1 ? palette.accent : settled ? palette.ink : palette.accent;
      const alpha = settled ? 0.95 : 0.5;
      ctx.fillStyle = `rgba(${colour[0]},${colour[1]},${colour[2]},${alpha})`;
      ctx.beginPath();
      for (const [rx, ry, rw, rh] of groups[k]) ctx.rect(rx, ry, rw, rh);
      ctx.fill();
    }

    // Residual hum under the writing: proof the voice is still there.
    if (base > 0.75) {
      const a = (base - 0.75) * 4 * 0.45;
      const [r, g, b] = palette.accent;
      ctx.strokeStyle = `rgba(${r},${g},${b},${a})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const baseline = height * 0.93;
      for (let i = 0; i <= 120; i += 1) {
        const x = (width * i) / 120;
        const taper = Math.sin((i / 120) * Math.PI);
        const y = baseline + Math.sin(t * 2.6 + i * 0.17) * 4 * taper;
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  };

  const render = (now) => {
    if (disposed) return;
    raf = requestAnimationFrame(render);
    if (!startedAt) startedAt = now;
    const t = (now - startedAt) / 1000;

    if (mode === 'wave') drawWave(t);
    else if (sample.points.length) drawMorph(t);
  };

  const start = () => {
    if (disposed || raf) return;
    // Resume where the cycle left off rather than snapping back to sound.
    startedAt = 0;
    raf = requestAnimationFrame(render);
  };

  const stop = () => {
    if (!raf) return;
    cancelAnimationFrame(raf);
    raf = 0;
  };

  // An offscreen window still runs rAF in some cases; don't burn battery
  // animating something nobody is looking at.
  const onVisibility = () => (document.hidden ? stop() : start());

  const ro = new ResizeObserver(() => measure());
  const themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const onTheme = () => measure();

  measure();

  if (reduce) {
    // One static frame: the resting meter, no motion. Loop mode leaves the
    // canvas blank because the caller's real text is already on screen.
    if (mode === 'wave') drawWave(0);
  } else {
    ro.observe(host);
    document.addEventListener('visibilitychange', onVisibility);
    themeQuery.addEventListener('change', onTheme);
    start();
  }

  return {
    destroy() {
      disposed = true;
      stop();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      themeQuery.removeEventListener('change', onTheme);
      canvas.remove();
    },
  };
}

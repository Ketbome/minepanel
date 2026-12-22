// Shared by the season effects: sizes a canvas to its box and runs one frame loop on it. Plain
// JS with no dependencies, so the panel and the docs run this same file.

export const pick = (min, max) => min + Math.random() * (max - min);
export const oneOf = (list) => list[Math.floor(Math.random() * list.length)];
export const prefersStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// draw(ctx, size, dt, elapsed) runs every frame until it returns false; dt counts 60ths of a
// second and elapsed is in ms, both paused while the tab is hidden. `cell` draws that many CSS
// pixels as one, for soft low-resolution effects.
export function stage(canvas, draw, { cell = 0 } = {}) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const size = { width: 0, height: 0, ratio: 1 };
  const fit = () => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    size.ratio = cell ? 1 / cell : Math.min(2, window.devicePixelRatio || 1);
    size.width = width;
    size.height = height;
    canvas.width = Math.max(1, Math.round(width * size.ratio));
    canvas.height = Math.max(1, Math.round(height * size.ratio));
  };
  let last = 0;
  let elapsed = 0;
  let frame = 0;
  let running = true;
  const paint = (ms) => {
    ctx.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, size.width, size.height);
    running = draw(ctx, size, ms / 16.67, elapsed) !== false;
  };
  const tick = (now) => {
    const ms = last ? Math.min(50, now - last) : 0;
    last = now;
    elapsed += ms;
    paint(ms);
    if (running) frame = requestAnimationFrame(tick);
  };
  // resizing clears the canvas, and the still frame of reduced motion has no next one
  const onResize = () => {
    fit();
    if (!running && prefersStill()) paint(0);
  };
  fit();
  window.addEventListener('resize', onResize);
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', onResize);
  };
}

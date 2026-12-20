// Synthesized with Web Audio: no files to ship. Each sound follows a click.
let ctx;

function audio() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// a soft boing: up and back down
export function hop() {
  const a = audio();
  for (const [from, to, delay, peak] of [[330, 660, 0, 0.05], [660, 440, 0.11, 0.035]]) {
    const at = a.currentTime + delay;
    const osc = a.createOscillator();
    osc.frequency.setValueAtTime(from, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + 0.11);
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
    osc.connect(gain).connect(a.destination);
    osc.start(at);
    osc.stop(at + 0.2);
  }
}

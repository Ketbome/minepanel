// Synthesized with Web Audio: no files to ship. Each sound follows a click.
let ctx;

function audio() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// a party horn: a buzzy note that bends up
export function horn() {
  const a = audio();
  const at = a.currentTime;
  const osc = a.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(330, at);
  osc.frequency.exponentialRampToValueAtTime(520, at + 0.18);
  const filter = a.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1800;
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.05, at + 0.02);
  gain.gain.setValueAtTime(0.05, at + 0.32);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
  osc.connect(filter).connect(gain).connect(a.destination);
  osc.start(at);
  osc.stop(at + 0.5);
}

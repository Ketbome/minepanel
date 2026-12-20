// Synthesized with Web Audio: no files to ship or license. Every sound follows a click.
let ctx: AudioContext | null = null;

function audio() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function tone(freq: number, { delay = 0, length = 0.25, peak = 0.06, to = freq, type = 'sine' as OscillatorType } = {}) {
  const a = audio();
  const at = a.currentTime + delay;
  const osc = a.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + length * 0.8);
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(a.destination);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

// a soft boing: up and back down
export function hop() {
  tone(330, { length: 0.12, to: 660, peak: 0.05 });
  tone(660, { delay: 0.11, length: 0.14, to: 440, peak: 0.035 });
}

// an egg picked up: two quick notes
export function found() {
  tone(1319, { length: 0.18, peak: 0.05, type: 'triangle' });
  tone(1760, { delay: 0.08, length: 0.3, peak: 0.05, type: 'triangle' });
}

// the basket full: a rising major arpeggio
export function fanfare() {
  [784, 988, 1175, 1568, 1976].forEach((freq, i) => tone(freq, { delay: i * 0.09, length: i === 4 ? 0.7 : 0.25, peak: 0.05, type: 'triangle' }));
}

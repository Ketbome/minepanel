// Synthesized with Web Audio: no files to ship or license. Every sound follows a click.
let ctx: AudioContext | null = null;

function audio() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

// a candle blown out: a short breath of filtered noise
export function puff() {
  const a = audio();
  const at = a.currentTime;
  const buffer = a.createBuffer(1, a.sampleRate * 0.3, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = buffer;
  const filter = a.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 1400;
  filter.Q.value = 0.7;
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.08, at + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
  src.connect(filter).connect(gain).connect(a.destination);
  src.start(at);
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

function bell(freq: number, delay: number) {
  const a = audio();
  const at = a.currentTime + delay;
  for (const [ratio, level] of [[1, 1], [2.76, 0.3]]) {
    const osc = a.createOscillator();
    osc.frequency.value = freq * ratio;
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.05 * level, at + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.7 / ratio);
    osc.connect(gain).connect(a.destination);
    osc.start(at);
    osc.stop(at + 0.8);
  }
}

// the first line of "Happy Birthday" (public domain) on bells
const SONG: [number, number][] = [
  [784, 0], [784, 0.3], [880, 0.45], [784, 0.9], [1047, 1.35], [988, 1.8],
];
export const song = () => SONG.forEach(([freq, at]) => bell(freq, at));

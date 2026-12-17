import { Polaroid } from './lettering';

const STARS = [
  { top: '14%', left: '30%', size: 18, delay: '0s' },
  { top: '70%', left: '24%', size: 12, delay: '0.8s' },
  { top: '22%', left: '68%', size: 14, delay: '1.4s' },
  { top: '78%', left: '72%', size: 20, delay: '0.4s' },
  { top: '46%', left: '8%', size: 10, delay: '2s' },
  { top: '52%', left: '92%', size: 12, delay: '1.1s' },
];

export function LoginPhotos() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {STARS.map((s) => (
        <span
          key={`${s.top}-${s.left}`}
          className="tp-twinkle absolute text-[var(--tp-pink)]"
          style={{ top: s.top, left: s.left, fontSize: s.size, animationDelay: s.delay }}
        >
          ✦
        </span>
      ))}
      <div className="hidden xl:block">
        <Polaroid photo="petals" caption="Eras" priority className="absolute left-[5%] top-24 w-52 -rotate-6" />
        <Polaroid photo="cliff" caption="1989" className="absolute bottom-16 left-[15%] w-40 rotate-4" />
        <Polaroid photo="tv" caption="Taylor's Version" priority className="absolute right-[5%] top-20 w-56 rotate-5" />
        <Polaroid photo="blue" caption="Eras Tour" className="absolute bottom-14 right-[14%] w-40 -rotate-4" />
      </div>
    </div>
  );
}

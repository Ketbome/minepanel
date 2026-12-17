import Image from 'next/image';
import { Lettering1989, PHOTOS, type PhotoKey } from './lettering';

const STRIP: PhotoKey[] = ['petals', 'blue', 'tv'];

export function HomeHero({ greeting }: { readonly greeting: React.ReactNode }) {
  return (
    <div className="mc-panel animate-fade-in-up overflow-hidden">
      <div className="relative">
      <Image
        src={PHOTOS.cliff.src}
        alt=""
        fill
        priority
        sizes="(min-width: 1024px) 1100px, 100vw"
        className="object-cover object-[50%_60%] opacity-60"
      />
      <div className="absolute inset-0 bg-gradient-to-r from-gray-950/90 via-gray-950/55 to-transparent" />
      <div className="relative flex min-h-40 items-center justify-between gap-4 p-5 sm:p-6">
        <div className="min-w-0">
          <Lettering1989 className="text-6xl sm:text-7xl" />
          <p className="mt-3 text-sm text-gray-200">{greeting}</p>
        </div>
        <div className="hidden shrink-0 items-center gap-3 sm:flex">
          {STRIP.map((key, i) => {
            const p = PHOTOS[key];
            return (
              <div
                key={key}
                className="relative h-32 w-20 overflow-hidden rounded-xl border-2 border-white/70 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.7)]"
                style={{ transform: `rotate(${(i - 1) * 5}deg)` }}
              >
                <Image src={p.src} alt={p.alt} fill sizes="80px" className="object-cover object-top" />
              </div>
            );
          })}
        </div>
      </div>
      </div>
    </div>
  );
}

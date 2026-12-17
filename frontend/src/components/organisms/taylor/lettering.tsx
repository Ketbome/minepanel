import Image from 'next/image';
import { cn } from '@/lib/utils';

export const PHOTOS = {
  petals: { src: '/taylor/eras-petals.webp', width: 554, height: 1108, alt: 'Eras Tour' },
  blue: { src: '/taylor/eras-blue.webp', width: 736, height: 1308, alt: 'Eras Tour' },
  cloud: { src: '/taylor/eras-cloud.webp', width: 736, height: 1308, alt: 'Eras Tour' },
  tv: { src: '/taylor/1989-tv.webp', width: 810, height: 1440, alt: "1989 (Taylor's Version)" },
  cliff: { src: '/taylor/1989-cliff.webp', width: 474, height: 840, alt: '1989' },
} as const;

export type PhotoKey = keyof typeof PHOTOS;

export function Lettering1989({ className, caption = true }: { readonly className?: string; readonly caption?: boolean }) {
  return (
    <span className={cn('tp-1989', className)}>
      1989
      {caption && <span className="tp-1989__sub">Taylor&apos;s Version</span>}
    </span>
  );
}

export function Polaroid({
  photo,
  caption,
  className,
  priority,
}: {
  readonly photo: PhotoKey;
  readonly caption: string;
  readonly className?: string;
  readonly priority?: boolean;
}) {
  const p = PHOTOS[photo];
  return (
    <figure className={cn('tp-polaroid relative', className)}>
      <Image src={p.src} width={p.width} height={p.height} alt={p.alt} priority={priority} sizes="240px" className="aspect-[3/4] w-full rounded-[3px] object-cover object-top" />
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

const BASE = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

export function TaylorBackdrop() {
  return (
    <div
      aria-hidden
      className="tp-backdrop"
      style={{
        backgroundImage: `linear-gradient(180deg, rgba(11,10,30,0.55), rgba(11,10,30,0.82)), url('${BASE}/taylor/sky.webp')`,
      }}
    />
  );
}

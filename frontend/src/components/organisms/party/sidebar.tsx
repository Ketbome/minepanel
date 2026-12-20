'use client';

import { useSeasonStore } from '@/lib/store/season-store';
import { Cake } from './cake';
import { Logo } from './logo';
import { Voxel } from './voxel';

// the cake for Minecraft's week, the logo for Minepanel's
export function Sidebar({ collapsed }: { readonly collapsed: boolean }) {
  const minepanel = useSeasonStore((s) => s.phase === 'minepanel');
  return minepanel ? <Logo collapsed={collapsed} /> : <Cake collapsed={collapsed} />;
}

// beside the login form, still
export function Login() {
  const minepanel = useSeasonStore((s) => s.phase === 'minepanel');
  return <div className="pa-login">{minepanel ? <Logo collapsed={false} still /> : <Voxel name="cake" />}</div>;
}

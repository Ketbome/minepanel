'use client';

import dynamic from 'next/dynamic';
import { type ComponentType, type ReactNode, useEffect } from 'react';
import { type Season, useSeasonStore } from '@/lib/store/season-store';

// The season themes cost nothing the rest of the year: these wrappers are all the app imports,
// and each season's art, styles and sounds load only while it is on.
const HalloweenLayer = dynamic(() => import('../halloween/layer').then((m) => m.Layer), { ssr: false });
const HalloweenToggle = dynamic(() => import('../halloween/toggle').then((m) => m.Toggle), { ssr: false });
const Pumpkin = dynamic(() => import('../halloween/pumpkin').then((m) => m.Pumpkin), { ssr: false });
const HeaderDecor = dynamic(() => import('../halloween/header').then((m) => m.HeaderDecor), { ssr: false });
const Lantern = dynamic(() => import('../halloween/header').then((m) => m.Lantern), { ssr: false });
const Ghost = dynamic(() => import('../halloween/ghost').then((m) => m.Ghost), { ssr: false });
const Bats = dynamic(() => import('../halloween/ghost').then((m) => m.Bats), { ssr: false });

const ChristmasLayer = dynamic(() => import('../christmas/layer').then((m) => m.Layer), { ssr: false });
const ChristmasToggle = dynamic(() => import('../christmas/toggle').then((m) => m.Toggle), { ssr: false });
const Tree = dynamic(() => import('../christmas/tree').then((m) => m.Tree), { ssr: false });
const Garland = dynamic(() => import('../christmas/garland').then((m) => m.Garland), { ssr: false });
const Snowman = dynamic(() => import('../christmas/snowman').then((m) => m.Snowman), { ssr: false });

const EasterLayer = dynamic(() => import('../easter/layer').then((m) => m.Layer), { ssr: false });
const EasterToggle = dynamic(() => import('../easter/toggle').then((m) => m.Toggle), { ssr: false });
const Bunny = dynamic(() => import('../easter/bunny').then((m) => m.Bunny), { ssr: false });
const Eggs = dynamic(() => import('../easter/eggs').then((m) => m.Eggs), { ssr: false });
const Peek = dynamic(() => import('../easter/peek').then((m) => m.Peek), { ssr: false });

const PartyLayer = dynamic(() => import('../party/layer').then((m) => m.Layer), { ssr: false });
const PartyToggle = dynamic(() => import('../party/toggle').then((m) => m.Toggle), { ssr: false });
const PartySidebar = dynamic(() => import('../party/sidebar').then((m) => m.Sidebar), { ssr: false });
const PartyLogin = dynamic(() => import('../party/sidebar').then((m) => m.Login), { ssr: false });
const Pennants = dynamic(() => import('../party/pennants').then((m) => m.Pennants), { ssr: false });

type Parts = Partial<Record<'layer' | 'toggle' | 'header' | 'lantern' | 'login' | 'backdrop', ComponentType>> & { sidebar?: ComponentType<{ collapsed: boolean }> };

// What each season puts where; a part a season does not list renders nothing (or the default).
const PARTS: Record<Season, Parts> = {
  halloween: { layer: HalloweenLayer, toggle: HalloweenToggle, sidebar: Pumpkin, header: HeaderDecor, lantern: Lantern, login: Ghost, backdrop: Bats },
  christmas: { layer: ChristmasLayer, toggle: ChristmasToggle, sidebar: Tree, header: Garland, login: Snowman },
  easter: { layer: EasterLayer, toggle: EasterToggle, sidebar: Bunny, header: Eggs, login: Peek },
  party: { layer: PartyLayer, toggle: PartyToggle, sidebar: PartySidebar, header: Pennants, login: PartyLogin },
};

// a constant, not a fresh {}: zustand re-renders whenever the selector returns a new object
const NONE: Parts = {};
const useParts = (always = false) => useSeasonStore((s) => (s.season && (always || s.enabled) ? PARTS[s.season] : NONE));

export function SeasonLayer() {
  const init = useSeasonStore((s) => s.init);
  const { layer: Layer } = useParts();
  // again after each local midnight, so the Advent door and the New Year phase follow the day
  useEffect(() => {
    init();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const now = new Date();
      timer = setTimeout(() => {
        init();
        schedule();
      }, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 1000);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [init]);
  return Layer ? <Layer /> : null;
}

// shown out of the theme too, so it can be turned back on
export function SeasonToggle() {
  const { toggle: Toggle } = useParts(true);
  return Toggle ? <Toggle /> : null;
}

export function SeasonSidebar({ collapsed }: { readonly collapsed: boolean }) {
  const { sidebar: Sidebar } = useParts();
  return Sidebar ? <Sidebar collapsed={collapsed} /> : null;
}

export function SeasonHeader() {
  const { header: Header } = useParts();
  return Header ? <Header /> : null;
}

export function SeasonLantern() {
  const { lantern: Lantern } = useParts();
  return Lantern ? <Lantern /> : null;
}

export function SeasonLogin() {
  const { login: Login } = useParts();
  return Login ? <Login /> : null;
}

// the login page's drifting blocks, unless the season brings its own
export function SeasonBackdrop({ children }: { readonly children: ReactNode }) {
  const { backdrop: Backdrop } = useParts();
  return Backdrop ? <Backdrop /> : children;
}

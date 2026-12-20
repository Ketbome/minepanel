import { create } from "zustand";

// One command palette for the whole dashboard: openers anywhere flip this, the palette reads it.
interface PaletteState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const usePaletteStore = create<PaletteState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

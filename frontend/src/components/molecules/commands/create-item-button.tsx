"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Hammer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/lib/hooks/useLanguage";

const ItemCreator = dynamic(() => import("./item-creator").then((module) => module.ItemCreator));

interface Target {
  recipient?: string;
  textureVersion?: string;
}
interface OpenRequest extends Target {
  trigger: HTMLButtonElement;
}

const OpenCreator = createContext<((target: OpenRequest) => void) | null>(null);

export function CreateItemButton(target: Target) {
  const { t } = useLanguage();
  const open = useContext(OpenCreator);
  return <Button type="button" variant="minepanelOutline" disabled={!open} onClick={(event) => open?.({ ...target, trigger: event.currentTarget })}><Hammer />{t("createItem")}</Button>;
}

interface ProviderProps {
  children: ReactNode;
  serverId: string;
  version: string;
  rconPort: string;
  rconPassword: string;
  running: boolean;
}

// Keep an open draft and its recipient stable when a background roster/profile refresh finishes.
export function ItemCreatorProvider({ children, ...server }: ProviderProps) {
  const [request, setRequest] = useState<OpenRequest | null>(null);
  return (
    <OpenCreator.Provider value={server.rconPort ? setRequest : null}>
      {children}
      {request && <ItemCreator {...server} {...request} onDismiss={() => setRequest(null)} />}
    </OpenCreator.Provider>
  );
}

"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Sidebar } from "@/components/organisms/Sidebar";
import { DashboardHeader } from "@/components/organisms/DashboardHeader";
import { CommandPalette } from "@/components/organisms/CommandPalette";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { useAuthStore } from "@/lib/store/auth-store";
import { useUIStore } from "@/lib/store/ui-store";

interface DashboardShellProps {
  readonly children: React.ReactNode;
}

export function DashboardShell({ children }: DashboardShellProps) {
  const { t } = useLanguage();
  const router = useRouter();
  const { isAuthenticated, isLoading, initialize } = useAuthStore();
  const { isSidebarCollapsed, isHydrated, setHydrated, setSidebarCollapsed } = useUIStore();

  useEffect(() => {
    initialize();
    // The expanded sidebar leaves a phone ~130px of content; start as a rail.
    if (window.matchMedia("(max-width: 767px)").matches) setSidebarCollapsed(true);
    setHydrated(true);
  }, [initialize, setHydrated, setSidebarCollapsed]);

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.push("/");
    }
  }, [isAuthenticated, isLoading, router]);

  if (!isHydrated || isLoading) {
    return (
      <div className="flex min-h-screen mp-blueprint items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-500 mx-auto mb-4"></div>
          <p className="text-gray-400">{!isHydrated ? t("initializing") : t("verifyingAuth")}</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return (
    <div className="flex min-h-screen mp-blueprint relative">
      <Sidebar />
      <CommandPalette />

      <div
        className={`flex flex-col relative z-10 transition-all duration-300 min-w-0 ${
          isSidebarCollapsed ? "ml-16 w-[calc(100%-4rem)]" : "ml-64 w-[calc(100%-16rem)]"
        }`}
      >
        <DashboardHeader />

        <main className="flex-1 px-3 pt-3 pb-6 sm:px-6 sm:pt-4 overflow-auto min-w-0">
          <div className="max-w-7xl mx-auto animate-fade-in min-w-0">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}

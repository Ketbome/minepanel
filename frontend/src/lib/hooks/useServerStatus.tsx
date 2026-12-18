import { useState, useEffect, useCallback } from "react";
import { mcToast } from "@/lib/utils/minecraft-toast";
import { getServerStatus as apiGetServerStatus, startServer as apiStartServer, stopServer as apiStopServer, forceStopServer as apiForceStopServer } from "@/services/docker/fetchs";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { usePolling } from "@/lib/hooks/usePolling";
import { useStatusStream } from "@/lib/hooks/useStatusStream";
import { useServersStore, ServerStatus } from "@/lib/store/servers-store";

export function useServerStatus(serverId: string) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<string>("unknown");
  const [isProcessingAction, setIsProcessingAction] = useState(false);
  const setServerStatus = useServersStore((state) => state.setServerStatus);
  const { statuses, connected } = useStatusStream();
  const streamed = statuses[serverId];

  const translateMessage = (message: string): string => {
    const knownKeys = ["serverStarted", "serverStopped", "connectionError", "unexpectedError", "SERVER_START_ERROR", "SERVER_STOP_ERROR"];
    if (knownKeys.includes(message)) {
      return t(message as "serverStarted" | "serverStopped" | "connectionError" | "unexpectedError" | "SERVER_START_ERROR" | "SERVER_STOP_ERROR");
    }
    return message;
  };

  const fetchStatus = useCallback(async () => {
    try {
      const data = await apiGetServerStatus(serverId);
      setStatus(data.status);
      setServerStatus(serverId, data.status as ServerStatus); // Sync global store
      return data.status;
    } catch (error) {
      console.error("Error fetching server status:", error);
      return "error";
    }
  }, [serverId, setServerStatus]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!connected || !streamed) return;
    setStatus(streamed);
    setServerStatus(serverId, streamed);
  }, [connected, streamed, serverId, setServerStatus]);

  // Pushed over the status stream while it is connected; polled only as a fallback.
  usePolling(fetchStatus, connected ? null : 10000);

  const startServer = async () => {
    setIsProcessingAction(true);
    try {
      const result = await apiStartServer(serverId);
      if (result.success) {
        mcToast.success(t("serverStarted"));
        setTimeout(fetchStatus, 3000);
        return true;
      } else {
        throw new Error(translateMessage(result.message || "SERVER_START_ERROR"));
      }
    } catch (error) {
      console.error("Error starting server:", error);
      const errorMessage = error instanceof Error ? translateMessage(error.message) : t("SERVER_START_ERROR");
      mcToast.error(errorMessage);
      return false;
    } finally {
      setIsProcessingAction(false);
    }
  };

  const stopServer = async () => {
    setIsProcessingAction(true);
    try {
      const result = await apiStopServer(serverId);
      if (result.success) {
        mcToast.success(t("serverStopped"));
        fetchStatus();
        return true;
      } else {
        throw new Error(translateMessage(result.message || "SERVER_STOP_ERROR"));
      }
    } catch (error) {
      console.error("Error stopping server:", error);
      const errorMessage = error instanceof Error ? translateMessage(error.message) : t("SERVER_STOP_ERROR");
      mcToast.error(errorMessage);
      return false;
    } finally {
      setIsProcessingAction(false);
    }
  };

  const forceStopServer = async () => {
    setIsProcessingAction(true);
    try {
      const result = await apiForceStopServer(serverId);
      if (result.success) {
        mcToast.success(t("serverStopped"));
        fetchStatus();
        return true;
      } else {
        throw new Error(translateMessage(result.message || "SERVER_STOP_ERROR"));
      }
    } catch (error) {
      console.error("Error force stopping server:", error);
      const errorMessage = error instanceof Error ? translateMessage(error.message) : t("SERVER_STOP_ERROR");
      mcToast.error(errorMessage);
      return false;
    } finally {
      setIsProcessingAction(false);
    }
  };

  return {
    status,
    isProcessingAction,
    fetchStatus,
    startServer,
    stopServer,
    forceStopServer,
  };
}

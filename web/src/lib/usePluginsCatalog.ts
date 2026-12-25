import { useCallback, useEffect, useRef, useState } from "react";
import { type PluginInfo, fetchPlugins, formatApiError } from "@/api/client";

export interface UsePluginsCatalogOptions {
  enabled?: boolean;
  fallbackError?: string;
}

export interface UsePluginsCatalogResult {
  plugins: PluginInfo[];
  loading: boolean;
  loadError: string | null;
  reload: () => Promise<void>;
}

/**
 * Loads the verified plugin catalog from PluginHost with AbortController cleanup,
 * stale-response sequence guarding, and automatic reset on session change.
 */
export function usePluginsCatalog(
  accessToken: string,
  onAuthExpired: () => void,
  options?: UsePluginsCatalogOptions,
): UsePluginsCatalogResult {
  const enabled = options?.enabled ?? true;
  const fallbackError = options?.fallbackError ?? "加载插件列表失败";

  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [loadError, setLoadError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

  useEffect(() => {
    setPlugins([]);
    setLoadError(null);
  }, [accessToken]);

  const reload = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setLoadError(null);
    try {
      const items = await fetchPlugins(accessToken, controller.signal);
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      setPlugins(items);
    } catch (err) {
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      const msg = formatApiError(err, onAuthExpiredRef.current, fallbackError);
      if (msg) {
        setLoadError(msg);
      }
    } finally {
      if (!controller.signal.aborted && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [accessToken, fallbackError]);

  useEffect(() => {
    if (!enabled) {
      abortRef.current?.abort();
      setLoading(false);
      return;
    }
    void reload();
    return () => {
      abortRef.current?.abort();
    };
  }, [enabled, reload]);

  return { plugins, loading, loadError, reload };
}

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

export function usePluginsCatalog(
  accessToken: string,
  onAuthExpired: () => void,
  options?: UsePluginsCatalogOptions,
): UsePluginsCatalogResult {
  const enabled = options?.enabled ?? true;
  const fallbackError = options?.fallbackError ?? "加载插件列表失败";

  const [prevToken, setPrevToken] = useState(accessToken);
  const [prevEnabled, setPrevEnabled] = useState(enabled);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [loadError, setLoadError] = useState<string | null>(null);

  if (prevToken !== accessToken || prevEnabled !== enabled) {
    if (prevToken !== accessToken) {
      setPrevToken(accessToken);
      setPlugins([]);
    }
    if (prevEnabled !== enabled) {
      setPrevEnabled(enabled);
    }
    setLoading(enabled);
    setLoadError(null);
  }

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const onAuthExpiredRef = useRef(onAuthExpired);

  useEffect(() => {
    onAuthExpiredRef.current = onAuthExpired;
  }, [onAuthExpired]);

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
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      setLoading(false);
      return;
    }
    void reload();
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    };
  }, [enabled, reload]);

  return { plugins, loading, loadError, reload };
}

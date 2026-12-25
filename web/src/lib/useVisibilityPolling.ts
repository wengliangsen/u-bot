import { useEffect, useRef } from "react";

const PASSIVE_REFRESH_DEDUPE_MS = 500;

/**
 * Periodically invokes `onPoll` while the page is visible, pauses polling when
 * `document.visibilityState === "hidden"`, and triggers a deduplicated sync
 * on window focus or when returning to visibility.
 */
export function useVisibilityPolling(
  onPoll: () => void,
  intervalMs: number,
  resetKey: string,
): void {
  const onPollRef = useRef(onPoll);

  useEffect(() => {
    onPollRef.current = onPoll;
  }, [onPoll]);

  useEffect(() => {
    let lastPassiveAt = 0;

    const triggerPassive = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      const now = Date.now();
      if (now - lastPassiveAt < PASSIVE_REFRESH_DEDUPE_MS) {
        return;
      }
      lastPassiveAt = now;
      onPollRef.current();
    };

    const timer = window.setInterval(triggerPassive, intervalMs);
    const handleFocus = () => {
      triggerPassive();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        triggerPassive();
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [intervalMs, resetKey]);
}

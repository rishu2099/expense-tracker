import { useEffect, useState } from "react";

/**
 * Delays showing a loading skeleton briefly so fast API responses render real
 * content immediately without a visual flash, while clearing synchronously when loading stops.
 */
export const useDelayedLoading = (isLoading, delayMs = 120) => {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!isLoading) {
      const resetId = window.setTimeout(() => setVisible(false), 0);
      return () => window.clearTimeout(resetId);
    }

    const timerId = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timerId);
  }, [isLoading, delayMs]);

  return Boolean(isLoading && visible);
};

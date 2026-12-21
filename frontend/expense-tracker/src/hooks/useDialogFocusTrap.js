import { useEffect, useId, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(", ");

const activeDialogStack = [];
const dialogContainerMap = new Map();
const pendingRestoreRafs = new Map();

const isElementVisibleAndFocusable = (element) => {
  if (!element || !element.isConnected) return false;
  if (element.hasAttribute("hidden")) return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  if (element.closest('[aria-hidden="true"]')) return false;

  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }

  return element.getClientRects().length > 0;
};

const getFocusableElements = (container) => {
  if (!container) return [];
  const candidates = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    const tabIndexAttr = el.getAttribute("tabindex");
    if (tabIndexAttr === "-1") return false;
    return isElementVisibleAndFocusable(el);
  });
};

const removeFromStack = (dialogId) => {
  for (let i = activeDialogStack.length - 1; i >= 0; i -= 1) {
    if (activeDialogStack[i] === dialogId) {
      activeDialogStack.splice(i, 1);
    }
  }
  dialogContainerMap.delete(dialogId);
};

/**
 * Provides topmost-aware focus trapping, initial focus placement, Escape dismissal,
 * and safe focus restoration for modals, confirmation dialogs, and modal drawers.
 */
export const useDialogFocusTrap = ({
  isOpen,
  containerRef,
  onEscape,
  initialFocusSelector,
  restoreFocus = true,
}) => {
  const dialogId = useId();

  const openerRef = useRef(null);
  const onEscapeRef = useRef(onEscape);
  const initialFocusSelectorRef = useRef(initialFocusSelector);

  useEffect(() => {
    onEscapeRef.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    initialFocusSelectorRef.current = initialFocusSelector;
  }, [initialFocusSelector]);

  useEffect(() => {
    if (!isOpen) {
      removeFromStack(dialogId);
      return undefined;
    }

    if (pendingRestoreRafs.has(dialogId)) {
      window.cancelAnimationFrame(pendingRestoreRafs.get(dialogId));
      pendingRestoreRafs.delete(dialogId);
    }

    const containerAtOpen = containerRef?.current || null;
    const currentActive =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Preserve original external opener across StrictMode remounts
    if (!openerRef.current || !containerAtOpen?.contains(currentActive)) {
      openerRef.current = currentActive;
    }

    removeFromStack(dialogId);
    activeDialogStack.push(dialogId);
    if (containerAtOpen) {
      dialogContainerMap.set(dialogId, containerAtOpen);
    }

    const focusRaf = window.requestAnimationFrame(() => {
      const container = containerRef?.current;
      if (!container || activeDialogStack[activeDialogStack.length - 1] !== dialogId) {
        return;
      }

      dialogContainerMap.set(dialogId, container);

      if (container.contains(document.activeElement)) {
        return;
      }

      const focusables = getFocusableElements(container);
      let target = null;

      if (initialFocusSelectorRef.current) {
        const preferred = container.querySelector(initialFocusSelectorRef.current);
        if (preferred && focusables.includes(preferred)) {
          target = preferred;
        }
      }

      if (!target) {
        const autoFocusCandidate = focusables.find((el) =>
          el.hasAttribute("autofocus")
        );
        target = autoFocusCandidate || focusables[0] || null;
      }

      if (target) {
        target.focus({ preventScroll: true });
      } else {
        if (!container.hasAttribute("tabindex")) {
          container.setAttribute("tabindex", "-1");
        }
        container.focus({ preventScroll: true });
      }
    });

    const handleKeyDown = (event) => {
      if (activeDialogStack[activeDialogStack.length - 1] !== dialogId) {
        return;
      }

      const container = containerRef?.current;
      if (!container) return;

      if (event.key === "Escape") {
        if (typeof onEscapeRef.current === "function") {
          event.preventDefault();
          onEscapeRef.current(event);
        }
        return;
      }

      if (event.key !== "Tab") return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        if (!container.hasAttribute("tabindex")) {
          container.setAttribute("tabindex", "-1");
        }
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (!container.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey) {
        if (active === first || active === container) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.cancelAnimationFrame(focusRaf);
      window.removeEventListener("keydown", handleKeyDown);
      removeFromStack(dialogId);

      const openerToRestore = openerRef.current;
      openerRef.current = null;

      if (!restoreFocus || !openerToRestore) return;

      const restoreRaf = window.requestAnimationFrame(() => {
        pendingRestoreRafs.delete(dialogId);

        if (!openerToRestore.isConnected || openerToRestore.hasAttribute("disabled")) {
          return;
        }

        const topId = activeDialogStack[activeDialogStack.length - 1];
        const topContainer = topId ? dialogContainerMap.get(topId) : null;

        // If another active dialog is open on top and does not own this opener, do not steal focus
        if (topContainer && !topContainer.contains(openerToRestore)) {
          return;
        }

        if (isElementVisibleAndFocusable(openerToRestore)) {
          openerToRestore.focus({ preventScroll: true });
        }
      });

      pendingRestoreRafs.set(dialogId, restoreRaf);
    };
  }, [dialogId, isOpen, containerRef, restoreFocus]);
};

export default useDialogFocusTrap;

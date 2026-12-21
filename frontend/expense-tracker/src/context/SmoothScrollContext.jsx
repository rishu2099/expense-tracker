/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import Lenis from "lenis";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion";

const noop = () => {};

const SmoothScrollContext = createContext({
  scrollToTop: noop,
  lockScroll: noop,
  unlockScroll: noop,
  resize: noop,
  isSmoothActive: false,
});

const LOCK_CLASS = "app-scroll-locked";

/**
 * Provides controlled lerp-based desktop wheel smoothing via Lenis while
 * preserving native mobile touch, runtime reduced-motion, and ref-counted overlay locks.
 */
export const SmoothScrollProvider = ({ children }) => {
  const prefersReducedMotion = usePrefersReducedMotion();
  const lenisRef = useRef(null);
  const lockCountRef = useRef(0);

  const syncDomLockState = useCallback(() => {
    if (typeof document === "undefined") return;
    const locked = lockCountRef.current > 0;
    document.documentElement.classList.toggle(LOCK_CLASS, locked);

    if (lenisRef.current) {
      if (locked) {
        lenisRef.current.stop();
      } else {
        lenisRef.current.start();
      }
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || prefersReducedMotion) {
      lenisRef.current = null;
      syncDomLockState();
      return undefined;
    }

    const lenis = new Lenis({
      lerp: 0.1,
      smoothWheel: true,
      syncTouch: false,
      wheelMultiplier: 1,
      autoRaf: false,
      allowNestedScroll: false,
      respectReducedMotion: false,
      prevent: (node) => {
        if (!(node instanceof HTMLElement)) return false;
        if (node === document.documentElement || node === document.body) {
          return false;
        }
        if (node.hasAttribute("data-lenis-prevent")) {
          return true;
        }
        const style = window.getComputedStyle(node);
        const canScrollY =
          (style.overflowY === "auto" ||
            style.overflowY === "scroll" ||
            style.overflowY === "overlay") &&
          node.scrollHeight > node.clientHeight + 1;
        return canScrollY;
      },
    });

    lenisRef.current = lenis;

    if (lockCountRef.current > 0) {
      lenis.stop();
      document.documentElement.classList.add(LOCK_CLASS);
    }

    let rafId = 0;
    const raf = (time) => {
      lenis.raf(time);
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (lenisRef.current === lenis) {
        lenisRef.current = null;
      }
      lenis.destroy();
    };
  }, [prefersReducedMotion, syncDomLockState]);

  const lockScroll = useCallback(() => {
    lockCountRef.current += 1;
    syncDomLockState();
  }, [syncDomLockState]);

  const unlockScroll = useCallback(() => {
    lockCountRef.current = Math.max(0, lockCountRef.current - 1);
    syncDomLockState();
  }, [syncDomLockState]);

  const scrollToTop = useCallback((immediate = true) => {
    if (lenisRef.current) {
      lenisRef.current.scrollTo(0, { immediate, force: true });
    }
    if (typeof window !== "undefined") {
      window.scrollTo({
        top: 0,
        left: 0,
        behavior: immediate ? "instant" : "smooth",
      });
    }
  }, []);

  const resize = useCallback(() => {
    lenisRef.current?.resize();
  }, []);

  const value = useMemo(
    () => ({
      scrollToTop,
      lockScroll,
      unlockScroll,
      resize,
      isSmoothActive: !prefersReducedMotion,
    }),
    [scrollToTop, lockScroll, unlockScroll, resize, prefersReducedMotion]
  );

  return (
    <SmoothScrollContext.Provider value={value}>
      {children}
    </SmoothScrollContext.Provider>
  );
};

/**
 * Access smooth-scroll controls (`scrollToTop`, `lockScroll`, `unlockScroll`, `resize`).
 */
export const useSmoothScroll = () => useContext(SmoothScrollContext);

/**
 * Acquires a reference-counted background scroll lock while `active` is true.
 */
export const useScrollLock = (active) => {
  const { lockScroll, unlockScroll } = useSmoothScroll();

  useEffect(() => {
    if (!active) return undefined;
    lockScroll();
    return () => {
      unlockScroll();
    };
  }, [active, lockScroll, unlockScroll]);
};

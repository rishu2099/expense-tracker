import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";

const EASE_OUT_EXPO = "cubic-bezier(0.22, 1, 0.36, 1)";

const VARIANT_CONFIG = {
  "fade-up": {
    duration: 500,
    hiddenTransform: "translate3d(0, 20px, 0)",
    visibleTransform: "translate3d(0, 0, 0)",
  },
  "soft-scale": {
    duration: 520,
    hiddenTransform: "scale(0.98) translate3d(0, 12px, 0)",
    visibleTransform: "scale(1) translate3d(0, 0, 0)",
  },
  list: {
    duration: 420,
    hiddenTransform: "translate3d(0, 14px, 0)",
    visibleTransform: "translate3d(0, 0, 0)",
  },
};

const canUseObserver = () =>
  typeof window !== "undefined" && typeof window.IntersectionObserver === "function";

/**
 * Reveals children once on viewport entry using IntersectionObserver, with safe fallback
 * and runtime prefers-reduced-motion support.
 */
const ScrollReveal = ({
  children,
  variant = "fade-up",
  delay = 0,
  duration,
  threshold = 0.06,
  rootMargin = "0px 0px -24px 0px",
  className = "",
  as: Component = "div",
  style: customStyle,
}) => {
  const prefersReducedMotion = usePrefersReducedMotion();
  const elementRef = useRef(null);

  const [revealed, setRevealed] = useState(
    () => prefersReducedMotion || !canUseObserver()
  );
  const [settled, setSettled] = useState(
    () => prefersReducedMotion || !canUseObserver()
  );

  useEffect(() => {
    if (prefersReducedMotion || !canUseObserver() || revealed) {
      return undefined;
    }

    const node = elementRef.current;
    if (!node) return undefined;

    let rafId = 0;
    let observer = null;

    const triggerReveal = () => {
      setRevealed(true);
      if (observer) {
        observer.unobserve(node);
        observer.disconnect();
        observer = null;
      }
    };

    try {
      observer = new window.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting || entry.intersectionRatio > 0) {
              triggerReveal();
              break;
            }
          }
        },
        { threshold, rootMargin }
      );
      observer.observe(node);

      // Ensure dynamically mounted content already inside viewport enters cleanly on next frame
      const rect = node.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.98 && rect.bottom > 0) {
        rafId = window.requestAnimationFrame(triggerReveal);
      }
    } catch {
      // Fallback: never leave content invisible if IntersectionObserver fails
      rafId = window.requestAnimationFrame(() => {
        setRevealed(true);
        setSettled(true);
      });
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (observer) observer.disconnect();
    };
  }, [prefersReducedMotion, revealed, threshold, rootMargin]);

  const config = VARIANT_CONFIG[variant] || VARIANT_CONFIG["fade-up"];
  const effectiveDuration = duration ?? config.duration;
  const clampedDelay = Math.max(0, Math.min(Number(delay) || 0, 360));
  const observerAvailable = canUseObserver();
  const isVisible = prefersReducedMotion || !observerAvailable || revealed;
  const isFinalRest = prefersReducedMotion || !observerAvailable || settled;

  const revealStyle = isFinalRest
    ? {
      opacity: 1,
      ...customStyle,
    }
    : {
      opacity: isVisible ? 1 : 0,
      transform: isVisible ? config.visibleTransform : config.hiddenTransform,
      transitionProperty: "opacity, transform",
      transitionDuration: `${effectiveDuration}ms`,
      transitionTimingFunction: EASE_OUT_EXPO,
      transitionDelay: isVisible && clampedDelay ? `${clampedDelay}ms` : "0ms",
      ...customStyle,
    };

  const handleTransitionEnd = (event) => {
    if (
      event.target === elementRef.current &&
      isVisible &&
      (event.propertyName === "transform" || event.propertyName === "opacity")
    ) {
      setSettled(true);
    }
  };

  return (
    <Component
      ref={elementRef}
      className={className}
      style={revealStyle}
      onTransitionEnd={handleTransitionEnd}
    >
      {children}
    </Component>
  );
};

/**
 * Animates only the visual fill width of a progress indicator when entering the viewport,
 * without altering any calculated numeric values.
 */
export const ProgressBarReveal = ({
  targetWidth,
  className = "",
  delay = 0,
  ariaLabel,
  ariaValue,
}) => {
  const prefersReducedMotion = usePrefersReducedMotion();
  const barRef = useRef(null);
  const [filled, setFilled] = useState(
    () => prefersReducedMotion || !canUseObserver()
  );

  useEffect(() => {
    if (prefersReducedMotion || !canUseObserver() || filled) {
      return undefined;
    }

    const node = barRef.current;
    if (!node) return undefined;

    let rafId = 0;
    let observer = null;

    const triggerFill = () => {
      setFilled(true);
      if (observer) {
        observer.unobserve(node);
        observer.disconnect();
        observer = null;
      }
    };

    try {
      observer = new window.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting || entry.intersectionRatio > 0) {
              triggerFill();
              break;
            }
          }
        },
        { threshold: 0.1 }
      );
      observer.observe(node);

      const rect = node.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.98 && rect.bottom > 0) {
        rafId = window.requestAnimationFrame(triggerFill);
      }
    } catch {
      rafId = window.requestAnimationFrame(() => setFilled(true));
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      if (observer) observer.disconnect();
    };
  }, [prefersReducedMotion, filled]);

  const normalizeTargetWidth = (raw) => {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return `${Math.min(100, Math.max(0, raw))}%`;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.endsWith("%")) {
        const parsed = Number.parseFloat(trimmed);
        if (Number.isFinite(parsed)) {
          return `${Math.min(100, Math.max(0, parsed))}%`;
        }
        return "0%";
      }
      return trimmed || "0%";
    }
    return "0%";
  };

  const isFilled = prefersReducedMotion || !canUseObserver() || filled;
  const clampedTargetWidth = normalizeTargetWidth(targetWidth);
  const numericValue = Number(ariaValue);
  const clampedValueNow = Number.isFinite(numericValue)
    ? Math.min(100, Math.max(0, Math.round(numericValue)))
    : undefined;

  return (
    <div
      ref={barRef}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clampedValueNow}
      className={className}
      style={{
        width: isFilled ? clampedTargetWidth : "0%",
        transition: prefersReducedMotion
          ? "none"
          : `width 650ms ${EASE_OUT_EXPO} ${delay}ms`,
      }}
    />
  );
};

export default ScrollReveal;

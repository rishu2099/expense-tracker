import { useEffect, useRef, useState } from "react";
import EmojiPicker, { Theme } from "emoji-picker-react";
import { LuImage, LuX } from "react-icons/lu";
import { useTheme } from "../../context/ThemeContext";

const EmojiPickerPopup = ({ icon, onSelect, setIcon, disabled = false }) => {
  const { resolvedTheme } = useTheme();
  const [isOpen, setIsOpen] = useState(false);
  const [prevIcon, setPrevIcon] = useState(icon);
  const triggerRef = useRef(null);

  if (prevIcon !== icon) {
    setPrevIcon(icon);
    if (!icon) {
      setIsOpen(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleEscapeCapture = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
      setIsOpen(false);
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    };

    window.addEventListener("keydown", handleEscapeCapture, true);
    return () => {
      window.removeEventListener("keydown", handleEscapeCapture, true);
    };
  }, [isOpen]);

  const handleEmojiClick = (emojiData) => {
    const selected = emojiData?.imageUrl || emojiData?.emoji;
    if (onSelect) onSelect(selected);
    if (setIcon) setIcon(selected);
    setIsOpen(false);
  };

  const handleRemove = (e) => {
    e.stopPropagation();
    if (disabled) return;
    if (onSelect) onSelect("");
    if (setIcon) setIcon("");
  };

  return (
    <div className="flex flex-col mb-4">
      <div className="flex items-center gap-3">
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-expanded={isOpen}
          onClick={() => setIsOpen((prev) => !prev)}
          className="group flex items-center gap-3 cursor-pointer rounded-xl pr-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <span className="icon-badge icon-badge--purple w-12 h-12 text-xl text-primary dark:text-purple-300 rounded-lg">
            {icon ? (
              <img
                src={icon}
                alt="Selected Icon"
                className="w-7 h-7 object-contain"
              />
            ) : (
              <LuImage className="text-xl text-primary dark:text-purple-300" />
            )}
          </span>
          <span className="text-sm font-medium text-gray-700 dark:text-slate-200 group-hover:text-primary dark:group-hover:text-purple-300 transition-colors">
            {icon ? "Change Icon" : "Pick Icon"}
          </span>
        </button>

        {icon && (
          <button
            type="button"
            disabled={disabled}
            className="text-xs text-red-500 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 font-medium cursor-pointer rounded px-1.5 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 disabled:cursor-not-allowed"
            onClick={handleRemove}
          >
            Remove
          </button>
        )}
      </div>

      {isOpen && (
        <div data-lenis-prevent className="relative z-50 mt-2 w-full">
          <div className="absolute top-0 left-0 w-full max-w-[min(320px,calc(100vw-24px))] shadow-2xl rounded-2xl bg-white dark:bg-[#19162d] border border-gray-100 dark:border-slate-700/80">
            <div className="relative w-full">
              <button
                type="button"
                aria-label="Close emoji picker"
                className="icon-glow-btn w-7 h-7 flex items-center justify-center bg-white dark:bg-[#1e1b33] border border-gray-200 dark:border-slate-600 rounded-full absolute -top-2 -right-2 z-10 cursor-pointer shadow-md hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsOpen(false);
                }}
              >
                <LuX className="text-sm text-gray-600 dark:text-slate-300" />
              </button>
              <EmojiPicker
                theme={resolvedTheme === "dark" ? Theme.DARK : Theme.LIGHT}
                onEmojiClick={handleEmojiClick}
                width="100%"
                height={380}
                style={{ minWidth: 0, maxWidth: "100%" }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmojiPickerPopup;

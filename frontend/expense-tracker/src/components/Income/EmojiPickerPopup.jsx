import React, { useState, useEffect } from "react";
import EmojiPicker from "emoji-picker-react";
import { LuImage, LuX } from "react-icons/lu";

const EmojiPickerPopup = ({ icon, onSelect, setIcon }) => {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!icon) {
      setIsOpen(false);
    }
  }, [icon]);

  const handleEmojiClick = (emojiData) => {
    const selected = emojiData?.imageUrl || emojiData?.emoji;
    if (onSelect) onSelect(selected);
    if (setIcon) setIcon(selected);
    setIsOpen(false);
  };

  const handleRemove = (e) => {
    e.stopPropagation();
    if (onSelect) onSelect("");
    if (setIcon) setIcon("");
  };

  return (
    <div className="flex flex-col mb-4">
      <div
        className="flex items-center gap-4 cursor-pointer"
        onClick={() => setIsOpen(!isOpen)}
      >
        <div className="w-12 h-12 flex items-center justify-center text-xl bg-purple-50 text-primary rounded-lg border border-purple-100 transition-colors hover:bg-purple-100/60">
          {icon ? (
            <img
              src={icon}
              alt="Selected Icon"
              className="w-7 h-7 object-contain"
            />
          ) : (
            <LuImage className="text-xl text-primary" />
          )}
        </div>
        <div className="flex items-center gap-2">
          <p className="text-sm font-medium text-gray-700">
            {icon ? "Change Icon" : "Pick Icon"}
          </p>
          {icon && (
            <button
              type="button"
              className="text-xs text-red-500 hover:text-red-700 font-medium cursor-pointer"
              onClick={handleRemove}
            >
              Remove
            </button>
          )}
        </div>
      </div>

      {isOpen && (
        <div className="relative z-50 mt-2">
          <div className="absolute top-0 left-0 shadow-2xl rounded-2xl bg-white border border-gray-100">
            <div className="relative">
              <button
                type="button"
                className="w-7 h-7 flex items-center justify-center bg-white border border-gray-200 rounded-full absolute -top-2 -right-2 z-10 cursor-pointer shadow-md hover:bg-gray-100"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsOpen(false);
                }}
              >
                <LuX className="text-sm text-gray-600" />
              </button>
              <EmojiPicker
                onEmojiClick={handleEmojiClick}
                width={320}
                height={380}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmojiPickerPopup;

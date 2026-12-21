import { useEffect, useRef, useState } from "react";
import { LuUser, LuUpload, LuTrash } from "react-icons/lu";
import CharAvatar from "../../Cards/CharAvatar";
import { resolveProfileImageUrl } from "../../../utils/apiPaths";

const MAX_IMAGE_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
]);
const ALLOWED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

const validateSelectedImage = (file) => {
  if (!file) {
    return { valid: false, message: "No image file selected." };
  }

  const fileName = String(file.name || "");
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx).toLowerCase() : "";
  const mime = String(file.type || "").toLowerCase();

  if (!ALLOWED_IMAGE_EXTENSIONS.has(ext) || !ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      message: "Only PNG and JPEG images (.png, .jpg, .jpeg) are allowed.",
    };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      message: "Selected image file cannot be empty.",
    };
  }

  if (file.size > MAX_IMAGE_FILE_SIZE_BYTES) {
    return {
      valid: false,
      message: "Image file size must not exceed 2 MB.",
    };
  }

  return { valid: true };
};

const ProfilePhotoSelector = ({
  image,
  setImage,
  existingImageUrl = null,
  isExistingRemoved,
  onRemoveExisting,
  onSelectLocalImage,
  onValidationError,
  fullName = "",
  disabled = false,
}) => {
  const inputRef = useRef(null);
  const [localPreview, setLocalPreview] = useState(null);
  const [failedImageUrl, setFailedImageUrl] = useState("");
  const [validationError, setValidationError] = useState("");
  const [internalRemovedUrl, setInternalRemovedUrl] = useState("");

  useEffect(() => {
    const urlToRevoke = localPreview?.url;
    if (!urlToRevoke) return undefined;

    return () => {
      URL.revokeObjectURL(urlToRevoke);
    };
  }, [localPreview]);

  const activeLocalPreviewUrl =
    image && localPreview?.file === image ? localPreview.url : null;

  const trimmedExistingUrl =
    typeof existingImageUrl === "string" && existingImageUrl.trim()
      ? existingImageUrl.trim()
      : null;

  const effectiveExistingRemoved =
    isExistingRemoved !== undefined
      ? Boolean(isExistingRemoved)
      : Boolean(trimmedExistingUrl && internalRemovedUrl === trimmedExistingUrl);

  const resolvedExistingUrl = resolveProfileImageUrl(trimmedExistingUrl);

  const activeExistingUrl =
    resolvedExistingUrl && !effectiveExistingRemoved ? resolvedExistingUrl : null;

  const displayedUrl = activeLocalPreviewUrl || activeExistingUrl;
  const isImageBroken = Boolean(displayedUrl) && failedImageUrl === displayedUrl;
  const showImageElement = Boolean(displayedUrl) && !isImageBroken;

  const handleImageChange = (event) => {
    const file = event.target.files?.[0];
    if (event.target) {
      event.target.value = "";
    }

    if (!file) return;

    const check = validateSelectedImage(file);
    if (!check.valid) {
      setValidationError(check.message);
      onValidationError?.(check.message);
      return;
    }

    const preview = URL.createObjectURL(file);
    setValidationError("");
    setFailedImageUrl("");
    if (isExistingRemoved === undefined) {
      setInternalRemovedUrl("");
    }
    setLocalPreview({ file, url: preview });
    setImage(file);
    onSelectLocalImage?.(file);
  };

  const handleRemoveImage = () => {
    if (disabled) return;
    setValidationError("");
    setFailedImageUrl("");

    // Removing a newly picked local file restores display to existingImageUrl (unless marked removed)
    if (image) {
      setLocalPreview(null);
      setImage(null);
      return;
    }

    // Removing the saved profile image marks existing image removal cleanly
    if (activeExistingUrl) {
      if (isExistingRemoved === undefined) {
        setInternalRemovedUrl(trimmedExistingUrl || "");
      }
      onRemoveExisting?.();
    }
  };

  const onChooseFile = () => {
    if (disabled) return;
    inputRef.current?.click();
  };

  return (
    <div className="flex flex-col items-center mb-6">
      <input
        type="file"
        accept=".png,.jpg,.jpeg,image/png,image/jpeg"
        ref={inputRef}
        disabled={disabled}
        onChange={handleImageChange}
        className="hidden"
      />

      {!showImageElement ? (
        <div className="icon-badge icon-badge--purple w-20 h-20 rounded-full relative">
          {fullName && fullName.trim() ? (
            <CharAvatar
              fullName={fullName}
              width="w-20"
              height="h-20"
              style="text-xl"
            />
          ) : (
            <LuUser className="text-4xl text-primary dark:text-purple-400" />
          )}

          <button
            type="button"
            aria-label="Upload profile photo"
            disabled={disabled}
            className="summary-orb-icon summary-orb-icon--purple w-8 h-8 text-white !absolute -bottom-1 -right-1 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={onChooseFile}
          >
            <LuUpload className="relative z-10" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <img
            src={displayedUrl}
            alt="profile photo"
            onError={() => setFailedImageUrl(displayedUrl || "")}
            className="w-20 h-20 rounded-full object-cover border border-gray-200/70 dark:border-slate-700/80"
          />

          {trimmedExistingUrl && (
            <button
              type="button"
              aria-label="Replace profile photo"
              disabled={disabled}
              className="summary-orb-icon summary-orb-icon--purple w-8 h-8 text-white !absolute -bottom-1 -left-1 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              onClick={onChooseFile}
            >
              <LuUpload className="relative z-10" />
            </button>
          )}

          <button
            type="button"
            aria-label={image ? "Clear selected photo" : "Remove profile photo"}
            disabled={disabled}
            className="summary-orb-icon summary-orb-icon--red w-8 h-8 text-white !absolute -bottom-1 -right-1 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500"
            onClick={handleRemoveImage}
          >
            <LuTrash className="relative z-10" />
          </button>
        </div>
      )}

      {isImageBroken && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-2 text-center">
          Unable to load profile image preview. Showing fallback avatar.
        </p>
      )}

      {validationError && (
        <p className="text-xs text-red-500 dark:text-red-400 mt-2 text-center">
          {validationError}
        </p>
      )}
    </div>
  );
};

export default ProfilePhotoSelector;

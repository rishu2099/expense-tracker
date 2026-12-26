import { useContext, useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import {
  LuCheck,
  LuInfo,
  LuLock,
  LuLogOut,
  LuMail,
  LuMonitor,
  LuMoon,
  LuRotateCcw,
  LuSettings,
  LuShieldCheck,
  LuSun,
  LuTriangleAlert,
  LuUser,
  LuX,
} from "react-icons/lu";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import ProfilePhotoSelector from "../../components/layouts/Inputs/ProfilePhotoSelector";
import ThemedToaster from "../../components/layouts/ThemedToaster";
import { useTheme } from "../../context/ThemeContext";
import { UserContext } from "../../context/UserContext";
import { useUserAuth } from "../../hooks/useUserAuth";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import { API_PATHS } from "../../utils/apiPaths";
import axiosInstance from "../../utils/axiosInstance";
import { CURRENCY_OPTIONS } from "../../utils/data";
import { validateEmail } from "../../utils/helper";
import uploadImage from "../../utils/uploadImage";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import ScrollReveal from "../../components/common/ScrollReveal";

const MAX_FULL_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

const THEME_CHOICES = [
  {
    value: "light",
    label: "Light",
    description: "Classic purple-white daylight surface",
    icon: LuSun,
  },
  {
    value: "dark",
    label: "Dark",
    description: "Low-glare dark workspace surfaces",
    icon: LuMoon,
  },
  {
    value: "system",
    label: "System",
    description: "Automatically follows OS preference",
    icon: LuMonitor,
  },
];

const formatMemberSince = (rawDate) => {
  if (!rawDate) return "";
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(parsed);
};

const ProfileSettings = () => {
  useUserAuth();

  const navigate = useNavigate();
  const { user, updateUser, clearUser } = useContext(UserContext);
  const { themePreference, resolvedTheme, setThemePreference } = useTheme();
  const showProfileSkeleton = useDelayedLoading(!user);

  const savedFullName = String(user?.fullName || "");
  const savedCurrency = user?.currency || "USD";
  const savedProfileImageUrl = user?.profileImageUrl || null;
  const savedEmail = String(user?.email || "");
  const memberSince = formatMemberSince(user?.createdAt);

  const personalSnapshotKey = user
    ? `${user._id || ""}:${savedFullName}:${savedCurrency}:${savedProfileImageUrl || ""}`
    : "";
  const [prevSnapshotKey, setPrevSnapshotKey] = useState(personalSnapshotKey);

  // Personal Information state
  const [fullName, setFullName] = useState(savedFullName);
  const [currency, setCurrency] = useState(savedCurrency);
  const [selectedPhotoFile, setSelectedPhotoFile] = useState(null);
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);
  const [personalError, setPersonalError] = useState("");
  const [personalSuccess, setPersonalSuccess] = useState("");
  const [personalInvalidField, setPersonalInvalidField] = useState(null);
  const [isSavingPersonal, setIsSavingPersonal] = useState(false);

  if (prevSnapshotKey !== personalSnapshotKey) {
    setPrevSnapshotKey(personalSnapshotKey);
    setFullName(savedFullName);
    setCurrency(savedCurrency);
    setSelectedPhotoFile(null);
    setRemoveExistingPhoto(false);
    setPersonalError("");
    setPersonalInvalidField(null);
  }

  // Change Email state
  const [isEmailExpanded, setIsEmailExpanded] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [emailCurrentPassword, setEmailCurrentPassword] = useState("");
  const [confirmEmailChange, setConfirmEmailChange] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [emailSuccess, setEmailSuccess] = useState("");
  const [emailInvalidField, setEmailInvalidField] = useState(null);
  const [isSavingEmail, setIsSavingEmail] = useState(false);

  // Change Password state (masked inputs only, no visibility toggles)
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [passwordSuccess, setPasswordSuccess] = useState("");
  const [passwordInvalidField, setPasswordInvalidField] = useState(null);
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  // Account action state
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);

  const isMountedRef = useRef(true);
  const unsavedDialogRef = useRef(null);
  const logoutDialogRef = useRef(null);
  const fullNameRef = useRef(null);
  const currencyRef = useRef(null);
  const newEmailRef = useRef(null);
  const emailCurrentPasswordRef = useRef(null);
  const confirmEmailRef = useRef(null);
  const currentPasswordRef = useRef(null);
  const newPasswordRef = useRef(null);
  const confirmPasswordRef = useRef(null);
  const isSavingPersonalRef = useRef(false);
  const isSavingEmailRef = useRef(false);
  const isSavingPasswordRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Track dirty state separately for Personal Info, Email, and Password forms
  const isPersonalDirty =
    Boolean(user) &&
    (fullName.trim() !== savedFullName.trim() ||
      currency !== savedCurrency ||
      Boolean(selectedPhotoFile) ||
      (removeExistingPhoto && Boolean(savedProfileImageUrl)));

  const isEmailDirty =
    isEmailExpanded &&
    (newEmail.trim().length > 0 ||
      emailCurrentPassword.length > 0 ||
      confirmEmailChange);

  const isPasswordDirty =
    currentPassword.length > 0 ||
    newPassword.length > 0 ||
    confirmPassword.length > 0;

  const hasUnsavedChanges =
    isPersonalDirty || isEmailDirty || isPasswordDirty;

  // Browser refresh / tab-close protection
  useEffect(() => {
    if (!hasUnsavedChanges) return undefined;

    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedChanges]);

  // Block internal route transitions and Browser Back/Forward when forms have unsaved changes
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const hasAuthToken = Boolean(localStorage.getItem("token"));
    return (
      hasUnsavedChanges &&
      hasAuthToken &&
      currentLocation.pathname !== nextLocation.pathname
    );
  });

  useScrollLock(Boolean(blocker.state === "blocked" || confirmLogoutOpen));

  useDialogFocusTrap({
    isOpen: blocker.state === "blocked",
    containerRef: unsavedDialogRef,
    onEscape: () => blocker.reset?.(),
  });

  useDialogFocusTrap({
    isOpen: Boolean(confirmLogoutOpen && blocker.state !== "blocked"),
    containerRef: logoutDialogRef,
    onEscape: () => setConfirmLogoutOpen(false),
  });

  const handleResetPersonalInfo = () => {
    setFullName(savedFullName);
    setCurrency(savedCurrency);
    setSelectedPhotoFile(null);
    setRemoveExistingPhoto(false);
    setPersonalError("");
    setPersonalSuccess("");
    setPersonalInvalidField(null);
  };

  const handleSavePersonalInfo = async (e) => {
    e.preventDefault();
    if (isSavingPersonalRef.current) return;

    setPersonalError("");
    setPersonalSuccess("");
    setPersonalInvalidField(null);

    const trimmedName = fullName.trim();
    if (!trimmedName) {
      setPersonalError("Full name cannot be empty.");
      setPersonalInvalidField("fullName");
      fullNameRef.current?.focus();
      return;
    }
    if (trimmedName.length > MAX_FULL_NAME_LENGTH) {
      setPersonalError(
        `Full name cannot exceed ${MAX_FULL_NAME_LENGTH} characters.`
      );
      setPersonalInvalidField("fullName");
      fullNameRef.current?.focus();
      return;
    }

    const isSupportedCurrency = CURRENCY_OPTIONS.some(
      (opt) => opt.code === currency
    );
    if (!isSupportedCurrency) {
      setPersonalError("Please select a supported account currency.");
      setPersonalInvalidField("currency");
      currencyRef.current?.focus();
      return;
    }

    isSavingPersonalRef.current = true;
    setIsSavingPersonal(true);

    try {
      let nextProfileImageUrl;
      let uploadClaimToken;

      // Upload selected image only on Save Changes; abort profile update if upload fails
      if (selectedPhotoFile) {
        const uploadRes = await uploadImage(
          selectedPhotoFile,
          API_PATHS.IMAGE.UPLOAD_PROFILE_IMAGE
        );
        if (!uploadRes?.imageUrl) {
          throw new Error("Image upload failed to return a valid URL.");
        }
        nextProfileImageUrl = uploadRes.imageUrl;
        if (uploadRes.uploadClaimToken) {
          uploadClaimToken = uploadRes.uploadClaimToken;
        }
      } else if (removeExistingPhoto) {
        nextProfileImageUrl = null;
      }

      const payload = {
        fullName: trimmedName,
        currency,
      };
      if (nextProfileImageUrl !== undefined) {
        payload.profileImageUrl = nextProfileImageUrl;
      }
      if (uploadClaimToken) {
        payload.uploadClaimToken = uploadClaimToken;
      }

      const response = await axiosInstance.put(
        API_PATHS.AUTH.UPDATE_PROFILE,
        payload
      );

      if (!isMountedRef.current) return;

      const updatedUser = response.data?.user;
      if (updatedUser) {
        updateUser(updatedUser);
      }
      setSelectedPhotoFile(null);
      setRemoveExistingPhoto(false);
      setPersonalError("");
      setPersonalSuccess("Personal details saved.");
      toast.success(response.data?.message || "Profile updated successfully");
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg =
        err.response?.data?.message ||
        err.message ||
        "Unable to save profile changes. Please try again.";
      setPersonalError(msg);
      toast.error(msg);
    } finally {
      isSavingPersonalRef.current = false;
      if (isMountedRef.current) {
        setIsSavingPersonal(false);
      }
    }
  };

  const handleToggleEmailPanel = () => {
    setEmailError("");
    setEmailSuccess("");
    if (isEmailExpanded) {
      setNewEmail("");
      setEmailCurrentPassword("");
      setConfirmEmailChange(false);
      setIsEmailExpanded(false);
    } else {
      setIsEmailExpanded(true);
    }
  };

  const handleChangeEmail = async (e) => {
    e.preventDefault();
    if (isSavingEmailRef.current) return;

    setEmailError("");
    setEmailSuccess("");
    setEmailInvalidField(null);

    const trimmedEmail = newEmail.trim().toLowerCase();
    if (
      !trimmedEmail ||
      trimmedEmail.length > MAX_EMAIL_LENGTH ||
      !validateEmail(trimmedEmail)
    ) {
      setEmailError("Please enter a valid new email address.");
      setEmailInvalidField("newEmail");
      newEmailRef.current?.focus();
      return;
    }

    if (trimmedEmail === savedEmail.trim().toLowerCase()) {
      setEmailError("New email must be different from your current email.");
      setEmailInvalidField("newEmail");
      newEmailRef.current?.focus();
      return;
    }

    if (!emailCurrentPassword) {
      setEmailError("Current password is required to change your email.");
      setEmailInvalidField("currentPassword");
      emailCurrentPasswordRef.current?.focus();
      return;
    }

    if (!confirmEmailChange) {
      setEmailError(
        "Please confirm that email updates take effect immediately without verification."
      );
      setEmailInvalidField("confirmEmail");
      confirmEmailRef.current?.focus();
      return;
    }

    isSavingEmailRef.current = true;
    setIsSavingEmail(true);

    try {
      const response = await axiosInstance.put(API_PATHS.AUTH.CHANGE_EMAIL, {
        newEmail: trimmedEmail,
        currentPassword: emailCurrentPassword,
        confirmEmailChange: true,
      });

      if (!isMountedRef.current) return;

      if (response.data?.token) {
        localStorage.setItem("token", response.data.token);
      }
      if (response.data?.user) {
        updateUser(response.data.user);
      }
      setNewEmail("");
      setEmailCurrentPassword("");
      setConfirmEmailChange(false);
      setIsEmailExpanded(false);
      setEmailSuccess(
        response.data?.message ||
          "Email updated successfully (unverified local mode)."
      );
      toast.success("Email address updated");
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg =
        err.response?.data?.message ||
        "Unable to update email address. Please try again.";
      setEmailError(msg);
      toast.error(msg);
    } finally {
      isSavingEmailRef.current = false;
      if (isMountedRef.current) {
        setIsSavingEmail(false);
      }
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    if (isSavingPasswordRef.current) return;

    setPasswordError("");
    setPasswordSuccess("");
    setPasswordInvalidField(null);

    if (!currentPassword) {
      setPasswordError("Current password is required.");
      setPasswordInvalidField("currentPassword");
      currentPasswordRef.current?.focus();
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setPasswordError(
        `New password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
      );
      setPasswordInvalidField("newPassword");
      newPasswordRef.current?.focus();
      return;
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      setPasswordError(
        `New password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`
      );
      setPasswordInvalidField("newPassword");
      newPasswordRef.current?.focus();
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError(
        "New password must be different from your current password."
      );
      setPasswordInvalidField("newPassword");
      newPasswordRef.current?.focus();
      return;
    }
    if (confirmPassword !== newPassword) {
      setPasswordError("New password and confirmation do not match.");
      setPasswordInvalidField("confirmPassword");
      confirmPasswordRef.current?.focus();
      return;
    }

    isSavingPasswordRef.current = true;
    setIsSavingPassword(true);

    try {
      const response = await axiosInstance.put(
        API_PATHS.AUTH.CHANGE_PASSWORD,
        {
          currentPassword,
          newPassword,
          confirmPassword,
        }
      );

      if (!isMountedRef.current) return;

      // Immediately store rotated token so current session stays authenticated
      if (response.data?.token) {
        localStorage.setItem("token", response.data.token);
      }
      if (response.data?.user) {
        updateUser(response.data.user);
      }

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSuccess(
        "Password updated. Other active sessions have been signed out."
      );
      toast.success("Password updated successfully");
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg =
        err.response?.data?.message ||
        "Unable to update password. Please try again.";
      setPasswordError(msg);
      toast.error(msg);
    } finally {
      isSavingPasswordRef.current = false;
      if (isMountedRef.current) {
        setIsSavingPassword(false);
      }
    }
  };

  const executeLogout = () => {
    setConfirmLogoutOpen(false);
    localStorage.removeItem("token");
    clearUser();
    navigate("/login", { replace: true });
  };

  const dirtySectionLabels = [
    isPersonalDirty ? "Personal Information" : null,
    isEmailDirty ? "Change Email" : null,
    isPasswordDirty ? "Change Password" : null,
  ].filter(Boolean);

  return (
    <DashboardLayout activeMenu="Profile Settings">
      <div className="my-5 mx-auto max-w-7xl space-y-6">
        {/* Header Card */}
        <div className="card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="icon-badge icon-badge--purple w-12 h-12 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
              <LuSettings />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                Profile Settings
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Manage your personal details, security and appearance.
              </p>
            </div>
          </div>

          {memberSince && (
            <span className="text-xs font-medium text-gray-600 dark:text-slate-300 bg-gray-50 dark:bg-[#1b1830] px-3 py-1.5 rounded-full border border-gray-200/70 dark:border-slate-700/80 self-start sm:self-center shrink-0">
              Member since {memberSince}
            </span>
          )}
        </div>

        {/* Initial Loading Skeleton */}
        {showProfileSkeleton ? (
          <div
            aria-label="Loading profile settings"
            className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-pulse motion-reduce:animate-none"
          >
            <div className="lg:col-span-7 space-y-6">
              {/* Personal Info Skeleton */}
              <div className="card space-y-5">
                <div className="flex items-center gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="w-9 h-9 rounded-xl bg-purple-100/70 dark:bg-purple-500/20 shrink-0" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-4 w-36 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-3 w-56 bg-gray-100 dark:bg-slate-800 rounded" />
                  </div>
                </div>
                <div className="flex justify-center py-2">
                  <div className="w-20 h-20 rounded-full bg-purple-100/70 dark:bg-purple-500/20" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="h-11 rounded-lg bg-gray-100 dark:bg-[#1b1830]" />
                  <div className="h-11 rounded-lg bg-gray-100 dark:bg-[#1b1830]" />
                </div>
                <div className="h-16 rounded-xl bg-gray-100/80 dark:bg-[#1b1830]" />
              </div>

              {/* Security Skeleton */}
              <div className="card space-y-4">
                <div className="flex items-center gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="w-9 h-9 rounded-xl bg-purple-100/70 dark:bg-purple-500/20 shrink-0" />
                  <div className="space-y-1.5 flex-1">
                    <div className="h-4 w-28 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-3 w-48 bg-gray-100 dark:bg-slate-800 rounded" />
                  </div>
                </div>
                <div className="h-11 rounded-lg bg-gray-100 dark:bg-[#1b1830]" />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="h-11 rounded-lg bg-gray-100 dark:bg-[#1b1830]" />
                  <div className="h-11 rounded-lg bg-gray-100 dark:bg-[#1b1830]" />
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 space-y-6">
              {/* Appearance Skeleton */}
              <div className="card space-y-4">
                <div className="space-y-1.5 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="h-4 w-28 bg-gray-200 dark:bg-slate-700 rounded" />
                  <div className="h-3 w-52 bg-gray-100 dark:bg-slate-800 rounded" />
                </div>
                <div className="space-y-2.5">
                  {[0, 1, 2].map((idx) => (
                    <div key={idx} className="h-16 rounded-xl bg-gray-100 dark:bg-[#1b1830]" />
                  ))}
                </div>
              </div>

              {/* Account Actions Skeleton */}
              <div className="card space-y-4">
                <div className="space-y-1.5 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="h-4 w-32 bg-gray-200 dark:bg-slate-700 rounded" />
                  <div className="h-3 w-48 bg-gray-100 dark:bg-slate-800 rounded" />
                </div>
                <div className="h-16 rounded-xl bg-gray-100 dark:bg-[#1b1830]" />
              </div>
            </div>
          </div>
        ) : user ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Personal Info & Security */}
            <div className="lg:col-span-7 space-y-6 min-w-0">
              {/* Personal Information Card */}
              <ScrollReveal delay={0} className="min-w-0">
              <div className="card space-y-5">
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <div className="icon-badge icon-badge--purple w-9 h-9 rounded-xl text-primary dark:text-purple-300 text-lg shrink-0">
                      <LuUser />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                        Personal Information
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-slate-400">
                        Update your display photo, full name, and default currency.
                      </p>
                    </div>
                  </div>
                  {isPersonalDirty && (
                    <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-500/30 shrink-0">
                      Unsaved
                    </span>
                  )}
                </div>

                <form onSubmit={handleSavePersonalInfo} className="space-y-4" noValidate>
                  <ProfilePhotoSelector
                    image={selectedPhotoFile}
                    setImage={(file) => {
                      setSelectedPhotoFile(file);
                      setPersonalError("");
                      setPersonalSuccess("");
                    }}
                    existingImageUrl={savedProfileImageUrl}
                    isExistingRemoved={removeExistingPhoto}
                    onRemoveExisting={() => {
                      setRemoveExistingPhoto(true);
                      setPersonalError("");
                      setPersonalSuccess("");
                    }}
                    onSelectLocalImage={() => {
                      setRemoveExistingPhoto(false);
                    }}
                    onValidationError={(msg) => setPersonalError(msg)}
                    fullName={fullName || savedFullName}
                    disabled={isSavingPersonal}
                  />

                  {removeExistingPhoto && savedProfileImageUrl && !selectedPhotoFile && (
                    <p
                      role="status"
                      aria-live="polite"
                      className="text-xs text-amber-700 dark:text-amber-400 text-center -mt-3"
                    >
                      Profile photo marked for removal. Click Save Changes to apply.
                    </p>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="settings-full-name"
                        className="text-[13px] text-slate-800 dark:text-slate-300 block"
                      >
                        Full Name
                      </label>
                      <input
                        ref={fullNameRef}
                        id="settings-full-name"
                        type="text"
                        autoComplete="name"
                        required
                        aria-invalid={personalInvalidField === "fullName"}
                        aria-describedby={personalInvalidField === "fullName" && personalError ? "personal-info-error" : undefined}
                        value={fullName}
                        disabled={isSavingPersonal}
                        placeholder="Enter your full name"
                        onChange={(e) => {
                          setFullName(e.target.value);
                          setPersonalError("");
                          setPersonalSuccess("");
                          if (personalInvalidField === "fullName") {
                            setPersonalInvalidField(null);
                          }
                        }}
                        className={`input-box ${personalInvalidField === "fullName" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="settings-currency"
                        className="text-[13px] text-slate-800 dark:text-slate-300 block"
                      >
                        Account Currency
                      </label>
                      <select
                        ref={currencyRef}
                        id="settings-currency"
                        value={currency}
                        aria-invalid={personalInvalidField === "currency"}
                        aria-describedby={personalInvalidField === "currency" && personalError ? "personal-info-error" : undefined}
                        disabled={isSavingPersonal}
                        onChange={(e) => {
                          setCurrency(e.target.value);
                          setPersonalError("");
                          setPersonalSuccess("");
                          if (personalInvalidField === "currency") {
                            setPersonalInvalidField(null);
                          }
                        }}
                        className={`input-box ${personalInvalidField === "currency" ? "input-box--error" : ""} !mb-0 cursor-pointer disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                      >
                        {CURRENCY_OPTIONS.map((opt) => (
                          <option
                            key={opt.code}
                            value={opt.code}
                            className="bg-white text-black dark:bg-slate-900 dark:text-slate-100"
                          >
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {personalError && (
                    <div
                      id="personal-info-error"
                      role="alert"
                      className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"
                    >
                      <LuTriangleAlert className="text-base shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{personalError}</span>
                    </div>
                  )}

                  {personalSuccess && (
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                      <LuCheck className="text-base shrink-0 mt-0.5" />
                      <span>{personalSuccess}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={!isPersonalDirty || isSavingPersonal}
                      onClick={handleResetPersonalInfo}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      <LuRotateCcw className="text-xs" />
                      <span>Reset Changes</span>
                    </button>

                    <button
                      type="submit"
                      disabled={!isPersonalDirty || isSavingPersonal}
                      className="inline-flex items-center gap-1.5 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none disabled:opacity-60 disabled:cursor-not-allowed shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {isSavingPersonal ? "Saving..." : "Save Changes"}
                    </button>
                  </div>
                </form>

                {/* Separate Email Address Section */}
                <div className="pt-5 border-t border-gray-100 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-gray-900 dark:text-white inline-flex items-center gap-1.5">
                          <LuMail className="text-primary dark:text-purple-400 text-base" />
                          Email Address
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-500/30">
                          Unverified — local account mode
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 break-all">
                        {savedEmail}
                      </p>
                    </div>

                    <button
                      type="button"
                      aria-expanded={isEmailExpanded}
                      onClick={handleToggleEmailPanel}
                      className="card-btn shrink-0"
                    >
                      {isEmailExpanded ? "Cancel Email Change" : "Change Email"}
                    </button>
                  </div>

                  {emailSuccess && !isEmailExpanded && (
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                      <LuCheck className="text-base shrink-0 mt-0.5" />
                      <span>{emailSuccess}</span>
                    </div>
                  )}

                  {isEmailExpanded && (
                    <form
                      onSubmit={handleChangeEmail}
                      noValidate
                      className="p-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-200/70 dark:border-slate-700/80 space-y-3.5"
                    >
                      <div className="flex items-start gap-2 text-xs text-purple-900 dark:text-purple-200 bg-purple-50/70 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/25 rounded-lg p-3">
                        <LuInfo className="text-primary dark:text-purple-300 text-base shrink-0 mt-0.5" />
                        <span>
                          Verification emails are not configured on this server. Changing your email updates your sign-in address immediately in local mode.
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label
                            htmlFor="settings-new-email"
                            className="text-[13px] text-slate-800 dark:text-slate-300 block"
                          >
                            New Email Address
                          </label>
                          <input
                            ref={newEmailRef}
                            id="settings-new-email"
                            type="email"
                            autoComplete="email"
                            required
                            aria-invalid={emailInvalidField === "newEmail"}
                            aria-describedby={emailInvalidField === "newEmail" && emailError ? "email-change-error" : undefined}
                            value={newEmail}
                            disabled={isSavingEmail}
                            placeholder="name@example.com"
                            onChange={(e) => {
                              setNewEmail(e.target.value);
                              setEmailError("");
                              if (emailInvalidField === "newEmail") {
                                setEmailInvalidField(null);
                              }
                            }}
                            className={`input-box ${emailInvalidField === "newEmail" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="settings-email-current-password"
                            className="text-[13px] text-slate-800 dark:text-slate-300 block"
                          >
                            Current Password
                          </label>
                          <input
                            ref={emailCurrentPasswordRef}
                            id="settings-email-current-password"
                            type="password"
                            autoComplete="current-password"
                            required
                            aria-invalid={emailInvalidField === "currentPassword"}
                            aria-describedby={emailInvalidField === "currentPassword" && emailError ? "email-change-error" : undefined}
                            value={emailCurrentPassword}
                            disabled={isSavingEmail}
                            placeholder="Enter current password"
                            onChange={(e) => {
                              setEmailCurrentPassword(e.target.value);
                              setEmailError("");
                              if (emailInvalidField === "currentPassword") {
                                setEmailInvalidField(null);
                              }
                            }}
                            className={`input-box ${emailInvalidField === "currentPassword" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-2.5 text-xs text-gray-700 dark:text-slate-300 cursor-pointer">
                        <input
                          ref={confirmEmailRef}
                          type="checkbox"
                          checked={confirmEmailChange}
                          aria-invalid={emailInvalidField === "confirmEmail"}
                          aria-describedby={emailInvalidField === "confirmEmail" && emailError ? "email-change-error" : undefined}
                          disabled={isSavingEmail}
                          onChange={(e) => {
                            setConfirmEmailChange(e.target.checked);
                            setEmailError("");
                            if (emailInvalidField === "confirmEmail") {
                              setEmailInvalidField(null);
                            }
                          }}
                          className="mt-0.5 rounded accent-[#875cf5] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        />
                        <span>
                          I confirm that this email changes immediately without a confirmation email in local account mode.
                        </span>
                      </label>

                      {emailError && (
                        <div
                          id="email-change-error"
                          role="alert"
                          className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"
                        >
                          <LuTriangleAlert className="text-base shrink-0 mt-0.5" aria-hidden="true" />
                          <span>{emailError}</span>
                        </div>
                      )}

                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={isSavingEmail}
                          className="bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none disabled:opacity-60 disabled:cursor-not-allowed shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                        >
                          {isSavingEmail ? "Updating..." : "Update Email"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
              </ScrollReveal>

              {/* Security Card — Change Password Only (Strictly masked, no eye toggle) */}
              <ScrollReveal delay={120} className="min-w-0">
              <div className="card space-y-5">
                <div className="flex items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5">
                    <div className="icon-badge icon-badge--purple w-9 h-9 rounded-xl text-primary dark:text-purple-300 text-lg shrink-0">
                      <LuShieldCheck />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                        Security
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-slate-400">
                        Update your password. Other active sessions will be signed out.
                      </p>
                    </div>
                  </div>
                  {isPasswordDirty && (
                    <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200/80 dark:border-amber-500/30 shrink-0">
                      Unsaved
                    </span>
                  )}
                </div>

                <form onSubmit={handleChangePassword} className="space-y-4" noValidate>
                  <div>
                    <label
                      htmlFor="settings-current-password"
                      className="text-[13px] text-slate-800 dark:text-slate-300 block"
                    >
                      Current Password
                    </label>
                    <input
                      ref={currentPasswordRef}
                      id="settings-current-password"
                      type="password"
                      required
                      aria-invalid={passwordInvalidField === "currentPassword"}
                      aria-describedby={passwordInvalidField === "currentPassword" && passwordError ? "password-change-error" : undefined}
                      value={currentPassword}
                      disabled={isSavingPassword}
                      autoComplete="current-password"
                      placeholder="Enter current password"
                      onChange={(e) => {
                        setCurrentPassword(e.target.value);
                        setPasswordError("");
                        setPasswordSuccess("");
                        if (passwordInvalidField === "currentPassword") {
                          setPasswordInvalidField(null);
                        }
                      }}
                      className={`input-box ${passwordInvalidField === "currentPassword" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="settings-new-password"
                        className="text-[13px] text-slate-800 dark:text-slate-300 block"
                      >
                        New Password
                      </label>
                      <input
                        ref={newPasswordRef}
                        id="settings-new-password"
                        type="password"
                        required
                        aria-invalid={passwordInvalidField === "newPassword"}
                        aria-describedby={passwordInvalidField === "newPassword" && passwordError ? "password-change-error" : undefined}
                        value={newPassword}
                        disabled={isSavingPassword}
                        autoComplete="new-password"
                        placeholder="Minimum 8 characters"
                        onChange={(e) => {
                          setNewPassword(e.target.value);
                          setPasswordError("");
                          setPasswordSuccess("");
                          if (passwordInvalidField === "newPassword") {
                            setPasswordInvalidField(null);
                          }
                        }}
                        className={`input-box ${passwordInvalidField === "newPassword" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="settings-confirm-password"
                        className="text-[13px] text-slate-800 dark:text-slate-300 block"
                      >
                        Confirm New Password
                      </label>
                      <input
                        ref={confirmPasswordRef}
                        id="settings-confirm-password"
                        type="password"
                        required
                        aria-invalid={passwordInvalidField === "confirmPassword"}
                        aria-describedby={passwordInvalidField === "confirmPassword" && passwordError ? "password-change-error" : undefined}
                        value={confirmPassword}
                        disabled={isSavingPassword}
                        autoComplete="new-password"
                        placeholder="Re-enter new password"
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          setPasswordError("");
                          setPasswordSuccess("");
                          if (passwordInvalidField === "confirmPassword") {
                            setPasswordInvalidField(null);
                          }
                        }}
                        className={`input-box ${passwordInvalidField === "confirmPassword" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                      />
                    </div>
                  </div>

                  {passwordError && (
                    <div
                      id="password-change-error"
                      role="alert"
                      className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300"
                    >
                      <LuTriangleAlert className="text-base shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{passwordError}</span>
                    </div>
                  )}

                  {passwordSuccess && (
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                      <LuCheck className="text-base shrink-0 mt-0.5" />
                      <span>{passwordSuccess}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
                    <span className="text-[11px] text-gray-500 dark:text-slate-400 inline-flex items-center gap-1.5">
                      <LuLock className="text-xs shrink-0" />
                      <span>Use 8–128 characters different from your current password.</span>
                    </span>

                    <button
                      type="submit"
                      disabled={isSavingPassword}
                      className="bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none disabled:opacity-60 disabled:cursor-not-allowed shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary shrink-0"
                    >
                      {isSavingPassword ? "Updating..." : "Change Password"}
                    </button>
                  </div>
                </form>
              </div>
              </ScrollReveal>
            </div>

            {/* Right Column: Appearance & Account Actions */}
            <div className="lg:col-span-5 space-y-6 min-w-0">
              {/* Appearance Card */}
              <ScrollReveal delay={80} className="min-w-0">
              <div className="card space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-gray-100 dark:border-slate-800">
                  <div>
                    <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                      Appearance
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                      Choose how Expense Tracker looks across devices on this browser.
                    </p>
                  </div>
                  {themePreference === "system" && (
                    <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-200/70 dark:border-purple-500/30 shrink-0">
                      Active: {resolvedTheme === "dark" ? "Dark" : "Light"}
                    </span>
                  )}
                </div>

                <div
                  role="radiogroup"
                  aria-label="Theme preference"
                  className="space-y-2.5"
                >
                  {THEME_CHOICES.map((choice) => {
                    const Icon = choice.icon;
                    const isSelected = themePreference === choice.value;

                    return (
                      <button
                        key={choice.value}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setThemePreference(choice.value)}
                        className={`card-interactive w-full flex items-center justify-between gap-3 p-3.5 rounded-xl border text-left motion-reduce:transition-none ${
                          isSelected
                            ? "bg-purple-50/80 dark:bg-purple-500/15 border-primary shadow-xs dark:shadow-none"
                            : "bg-gray-50/60 dark:bg-[#1b1830] border-gray-200/70 dark:border-slate-700/80 hover:bg-purple-50/40 dark:hover:bg-purple-500/10"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className={`w-9 h-9 rounded-lg text-lg shrink-0 ${
                              isSelected
                                ? "summary-orb-icon summary-orb-icon--purple !rounded-lg text-white"
                                : "icon-badge icon-badge--neutral text-gray-600 dark:text-slate-300"
                            }`}
                          >
                            <Icon className="relative z-10" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-gray-900 dark:text-white">
                              {choice.label}
                            </p>
                            <p className="text-xs text-gray-500 dark:text-slate-400">
                              {choice.description}
                            </p>
                          </div>
                        </div>

                        {isSelected && (
                          <span className="summary-orb-icon summary-orb-icon--purple w-6 h-6 text-white text-xs shrink-0">
                            <LuCheck className="relative z-10" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
              </ScrollReveal>

              {/* Account Actions Card */}
              <ScrollReveal delay={180} className="min-w-0">
              <div className="card space-y-4">
                <div className="pb-3 border-b border-gray-100 dark:border-slate-800">
                  <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                    Account Actions
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    Sign out of your current session on this browser. Your theme preference stays saved.
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-200/70 dark:border-slate-700/80">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-gray-900 dark:text-white">
                      Current Session
                    </p>
                    <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                      Signed in as {savedEmail}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setConfirmLogoutOpen(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-100 dark:hover:bg-rose-500/25 border border-rose-200/80 dark:border-rose-500/30 transition-colors motion-reduce:transition-none cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuLogOut className="text-sm" />
                    <span>Logout</span>
                  </button>
                </div>
              </div>
              </ScrollReveal>
            </div>
          </div>
        ) : null}
      </div>

      {/* Unsaved Changes Confirmation Dialog */}
      {blocker.state === "blocked" && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => blocker.reset?.()}
        >
          <div
            ref={unsavedDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="unsaved-changes-modal-title"
            tabIndex={-1}
            className="bg-white dark:bg-[#141224] w-full max-w-[440px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 my-auto motion-reduce:transition-none focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="icon-badge icon-badge--amber w-10 h-10 rounded-xl text-amber-600 dark:text-amber-400 text-lg shrink-0">
                  <LuTriangleAlert />
                </div>
                <div>
                  <h2
                    id="unsaved-changes-modal-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Discard Unsaved Changes?
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    You have unsaved edits that will be lost.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Stay on profile settings"
                onClick={() => blocker.reset?.()}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              Unsaved changes in{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {dirtySectionLabels.join(", ")}
              </span>{" "}
              have not been saved yet. Do you want to stay and keep editing, or discard them and leave this page?
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => blocker.reset?.()}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => blocker.proceed?.()}
                className="px-4 py-2 rounded-lg text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Discard Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logout Confirmation Dialog (never overlaps unsaved blocker) */}
      {confirmLogoutOpen && blocker.state !== "blocked" && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => setConfirmLogoutOpen(false)}
        >
          <div
            ref={logoutDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="logout-confirm-modal-title"
            tabIndex={-1}
            className="bg-white dark:bg-[#141224] w-full max-w-[420px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 my-auto motion-reduce:transition-none focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                  <LuLogOut />
                </div>
                <div>
                  <h2
                    id="logout-confirm-modal-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Sign Out?
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    End your current authenticated session.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close sign out confirmation"
                onClick={() => setConfirmLogoutOpen(false)}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              {hasUnsavedChanges
                ? "You have unsaved changes in your profile settings. Signing out will discard them and return you to the login screen."
                : "Are you sure you want to log out? Your theme preference will stay preserved."}
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => setConfirmLogoutOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeLogout}
                className="px-4 py-2 rounded-lg text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Logout
              </button>
            </div>
          </div>
        </div>
      )}

      <ThemedToaster />
    </DashboardLayout>
  );
};

export default ProfileSettings;

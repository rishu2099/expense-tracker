import { useContext, useRef, useState } from "react";
import { SIDE_MENU_DATA } from "../../utils/data";
import { UserContext } from "../../context/UserContext";
import { useLocation, useNavigate } from "react-router-dom";
import CharAvatar from "../Cards/CharAvatar";
import { resolveProfileImageUrl } from "../../utils/apiPaths";

const SideMenu = ({ activeMenu, onNavigate, variant = "desktop" }) => {
  const { user, clearUser } = useContext(UserContext);
  const asideRef = useRef(null);
  const [failedImageUrl, setFailedImageUrl] = useState("");
  const [tooltipState, setTooltipState] = useState({
    visible: false,
    label: "",
    top: 0,
    left: 0,
    isActive: false,
    isLogout: false,
    itemId: "",
  });

  const { pathname } = useLocation();
  const navigate = useNavigate();

  const isMobileDrawer = variant === "mobile";

  const handleOpenSettings = () => {
    setTooltipState((prev) => ({ ...prev, visible: false }));
    onNavigate?.();
    if (pathname !== "/settings") {
      navigate("/settings");
    }
  };

  const handleAvatarKeyDown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleOpenSettings();
    }
  };

  const avatarTriggerAriaLabel = "Profile avatar — double-click or press Enter to open profile settings";

  const resolvedProfileImageUrl = resolveProfileImageUrl(
    user?.profileImageUrl
  );

  const showProfileImage =
    Boolean(resolvedProfileImageUrl) &&
    failedImageUrl !== resolvedProfileImageUrl;

  const handleClick = (route) => {
    setTooltipState((prev) => ({ ...prev, visible: false }));
    onNavigate?.();
    if (route === "logout") {
      handleLogout();
      return;
    }

    if (pathname !== route) {
      navigate(route);
    }
  };

  const handleLogout = () => {
    localStorage.removeItem("token");
    clearUser();
    navigate("/login");
  };

  const showButtonTooltip = (event, item, isActive) => {
    if (isMobileDrawer) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const sidebarRight = asideRef.current?.getBoundingClientRect().right ?? rect.right + 20;
    setTooltipState({
      visible: true,
      label: item.label,
      top: rect.top + rect.height / 2,
      left: sidebarRight + 10,
      isActive,
      isLogout: item.path === "logout",
      itemId: item.id,
    });
  };

  const hideButtonTooltip = (itemId) => {
    if (isMobileDrawer) return;
    setTooltipState((prev) =>
      !itemId || prev.itemId === itemId ? { ...prev, visible: false } : prev
    );
  };

  if (isMobileDrawer) {
    return (
      <div className="w-64 h-[calc(100vh-61px)] supports-[height:100dvh]:h-[calc(100dvh-61px)] overflow-y-auto bg-white dark:bg-[#141224] border-r border-gray-200/50 dark:border-slate-800/80 p-5 z-20">
        {/* Mobile Profile Avatar Only (no name text; only circular avatar opens /settings on dblclick or Enter) */}
        <div className="flex flex-col items-center justify-center mt-3 mb-7 pb-5 border-b border-gray-100 dark:border-slate-800/80">
          <div
            role="button"
            tabIndex={0}
            aria-label={avatarTriggerAriaLabel}
            onDoubleClick={handleOpenSettings}
            onKeyDown={handleAvatarKeyDown}
            className="rounded-full select-none focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-primary"
          >
            {showProfileImage ? (
              <img
                src={resolvedProfileImageUrl}
                alt=""
                draggable={false}
                className="w-20 h-20 bg-slate-400 dark:bg-slate-700 rounded-full object-cover ring-2 ring-purple-500/20 dark:ring-purple-400/25 block"
                onError={() => setFailedImageUrl(resolvedProfileImageUrl)}
              />
            ) : (
              <CharAvatar
                fullName={user?.fullName}
                width="w-20"
                height="h-20"
                style="text-xl ring-2 ring-purple-500/20 dark:ring-purple-400/25"
              />
            )}
          </div>
        </div>

        {/* Mobile Drawer Navigation with Permanent Readable Labels + Circular Glowing Icons */}
        <nav aria-label="Primary navigation" className="space-y-2.5">
          {SIDE_MENU_DATA.map((item) => {
            const isActive =
              activeMenu === item.label || pathname === item.path;
            const isLogout = item.path === "logout";

            return (
              <button
                key={`mobile_menu_${item.id}`}
                type="button"
                aria-current={isActive ? "page" : undefined}
                className={`group w-full flex items-center gap-3 text-sm font-medium py-2 px-2.5 rounded-xl transition-colors duration-200 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${isActive
                  ? "text-primary dark:text-purple-200 bg-purple-50/90 dark:bg-purple-500/15 font-semibold"
                  : isLogout
                    ? "text-gray-700 dark:text-slate-200 hover:bg-rose-50/70 dark:hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300"
                    : "text-gray-800 dark:text-slate-200 hover:bg-purple-50/50 dark:hover:bg-slate-800/70"
                  }`}
                onClick={() => handleClick(item.path)}
              >
                <span
                  aria-hidden="true"
                  className={`sidebar-orb-btn w-10 h-10 shrink-0 ${isActive ? "sidebar-orb-btn--active" : ""
                    } ${isLogout ? "sidebar-orb-btn--logout" : ""}`}
                >
                  <item.icon className="text-lg" />
                </span>
                <span className="whitespace-nowrap truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  return (
    <aside
      ref={asideRef}
      aria-label="Sidebar"
      className="relative w-[84px] h-[calc(100vh-61px)] supports-[height:100dvh]:h-[calc(100dvh-61px)] bg-white dark:bg-[#141224] border-r border-gray-200/60 dark:border-slate-800/80 sticky top-[61px] z-30 flex flex-col items-center py-4 select-none"
    >
      {/* Desktop Compact Profile Avatar Only (no name text or floating pill; avatar-only dblclick/Enter opens /settings) */}
      <div className="relative flex flex-col items-center justify-center pb-4 mb-3 border-b border-gray-100 dark:border-slate-800/80 w-full shrink-0">
        <div
          role="button"
          tabIndex={0}
          aria-label={avatarTriggerAriaLabel}
          onDoubleClick={handleOpenSettings}
          onKeyDown={handleAvatarKeyDown}
          className="rounded-full select-none focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-primary"
        >
          {showProfileImage ? (
            <img
              src={resolvedProfileImageUrl}
              alt=""
              draggable={false}
              className="w-11 h-11 bg-slate-200 dark:bg-slate-700 rounded-full object-cover ring-2 ring-purple-500/25 dark:ring-purple-400/30 shadow-sm block"
              onError={() => setFailedImageUrl(resolvedProfileImageUrl)}
            />
          ) : (
            <CharAvatar
              fullName={user?.fullName}
              width="w-11"
              height="h-11"
              style="text-sm ring-2 ring-purple-500/25 dark:ring-purple-400/30 shadow-sm"
            />
          )}
        </div>
      </div>

      {/* Scrollable Circular Icon Navigation Rail */}
      <nav
        aria-label="Primary navigation"
        onScroll={() =>
          setTooltipState((prev) =>
            prev.visible ? { ...prev, visible: false } : prev
          )
        }
        className="flex-1 min-h-0 w-full overflow-y-auto flex flex-col items-center gap-3 py-1 px-2"
      >
        {SIDE_MENU_DATA.map((item) => {
          const isActive =
            activeMenu === item.label || pathname === item.path;
          const isLogout = item.path === "logout";
          const isTooltipTarget =
            tooltipState.visible && tooltipState.itemId === item.id;

          return (
            <button
              key={`menu_${item.id}`}
              type="button"
              aria-label={item.label}
              aria-current={isActive ? "page" : undefined}
              aria-describedby={
                isTooltipTarget ? "sidebar-floating-tooltip" : undefined
              }
              onClick={() => handleClick(item.path)}
              onMouseEnter={(e) => showButtonTooltip(e, item, isActive)}
              onMouseLeave={() => hideButtonTooltip(item.id)}
              onFocus={(e) => showButtonTooltip(e, item, isActive)}
              onBlur={() => hideButtonTooltip(item.id)}
              className={`sidebar-orb-btn w-11 h-11 shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-primary ${isActive ? "sidebar-orb-btn--active" : ""
                } ${isLogout ? "sidebar-orb-btn--logout" : ""}`}
            >
              <item.icon className="text-[19px] relative z-10" />
            </button>
          );
        })}
      </nav>

      {/* Non-Clipped Floating Hover/Focus Label Pill */}
      <div
        id="sidebar-floating-tooltip"
        role="tooltip"
        aria-hidden={!tooltipState.visible}
        style={{
          top: `${tooltipState.top}px`,
          left: `${tooltipState.left}px`,
        }}
        className={`fixed z-50 px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap border shadow-lg sidebar-tooltip ${tooltipState.visible ? "sidebar-tooltip--visible" : ""
          } ${tooltipState.isLogout
            ? "bg-white dark:bg-[#1e1b33] text-rose-600 dark:text-rose-300 border-rose-200/80 dark:border-rose-500/35 shadow-rose-500/10 dark:shadow-black/45"
            : tooltipState.isActive
              ? "bg-white dark:bg-[#1e1b33] text-primary dark:text-purple-200 border-purple-300 dark:border-purple-400/50 shadow-purple-500/20 dark:shadow-black/45"
              : "bg-white dark:bg-[#1e1b33] text-gray-900 dark:text-slate-100 border-purple-200/80 dark:border-purple-500/35 shadow-purple-500/15 dark:shadow-black/45"
          }`}
      >
        {tooltipState.label}
      </div>
    </aside>
  );
};

export default SideMenu;

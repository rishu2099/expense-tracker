import { useRef, useState } from "react";
import { HiOutlineMenu, HiOutlineX } from "react-icons/hi";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import SideMenu from "./SideMenu";

const Navbar = ({ activeMenu }) => {
  const [openSideMenu, setOpenSideMenu] = useState(false);
  const drawerRef = useRef(null);

  useScrollLock(openSideMenu);

  useDialogFocusTrap({
    isOpen: openSideMenu,
    containerRef: drawerRef,
    initialFocusSelector: 'nav button[aria-current="page"], nav button',
    onEscape: () => setOpenSideMenu(false),
  });

  return (
    <header className="flex items-center gap-5 bg-white dark:bg-[#141224] border-b border-gray-200/50 dark:border-slate-800/80 backdrop-blur-[2px] py-4 px-7 sticky top-0 z-30">
      {/* Mobile Menu Button */}
      <button
        type="button"
        aria-label={openSideMenu ? "Close navigation menu" : "Open navigation menu"}
        aria-expanded={openSideMenu}
        className="icon-glow-btn block lg:hidden text-black dark:text-slate-100 cursor-pointer shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        onClick={() => {
          setOpenSideMenu(!openSideMenu);
        }}
      >
        {openSideMenu ? (
          <HiOutlineX className="text-2xl" />
        ) : (
          <HiOutlineMenu className="text-2xl" />
        )}
      </button>

      {/* Logo / Title */}
      <span className="text-lg font-semibold text-black dark:text-white truncate">
        Expense Tracker
      </span>

      {/* Mobile Sidebar + Backdrop */}
      {openSideMenu && (
        <>
          <div
            className="fixed inset-0 top-[61px] bg-black/25 dark:bg-black/60 z-40 lg:hidden"
            onClick={() => setOpenSideMenu(false)}
            aria-hidden="true"
          />
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            tabIndex={-1}
            data-lenis-prevent
            className="fixed top-[61px] left-0 z-50 bg-white dark:bg-[#141224] shadow-lg lg:hidden focus:outline-none"
          >
            <SideMenu
              activeMenu={activeMenu}
              variant="mobile"
              onNavigate={() => setOpenSideMenu(false)}
            />
          </div>
        </>
      )}
    </header>
  );
};

export default Navbar;
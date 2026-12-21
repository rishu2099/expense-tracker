import { useContext, useEffect } from "react";
import { useLocation } from "react-router-dom";
import { UserContext } from "../../context/UserContext";
import { useSmoothScroll } from "../../context/SmoothScrollContext";
import Navbar from "./Navbar";
import SideMenu from "./SideMenu";

const DashboardLayout = ({ children, activeMenu }) => {
  const { user } = useContext(UserContext);
  const { pathname } = useLocation();
  const { scrollToTop } = useSmoothScroll();

  useEffect(() => {
    scrollToTop(true);
  }, [pathname, scrollToTop]);

  return (
    <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
      <Navbar activeMenu={activeMenu} />

      {user && (
        <div className="flex">
          {/* Desktop Sidebar */}
          <div className="hidden lg:block shrink-0">
            <SideMenu activeMenu={activeMenu} />
          </div>

          {/* Main Content */}
          <main className="grow min-w-0 overflow-x-clip mx-5 animate-fadeIn">
            {children}
          </main>
        </div>
      )}
    </div>
  );
};

export default DashboardLayout;
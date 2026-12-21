import { useContext, useEffect } from "react";
import { UserContext } from "../context/UserContext";
import { useNavigate } from "react-router-dom";

const hasStoredToken = () => {
  try {
    return Boolean(localStorage.getItem("token")?.trim());
  } catch {
    return false;
  }
};

export const useUserAuth = () => {
  const { user, authStatus, ensureUserAuth } = useContext(UserContext);
  const navigate = useNavigate();

  useEffect(() => {
    if (!hasStoredToken() || authStatus === "unauthenticated") {
      navigate("/login", { replace: true });
      return;
    }

    if (!user && authStatus !== "error" && authStatus !== "initializing") {
      ensureUserAuth();
    }
  }, [user, authStatus, ensureUserAuth, navigate]);
};

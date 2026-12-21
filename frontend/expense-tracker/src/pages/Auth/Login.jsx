import { useState, useContext, useRef } from "react";
import AuthLayout from "../../components/layouts/AuthLayout";
import { Link, useNavigate } from "react-router-dom";
import { LuTriangleAlert } from "react-icons/lu";
import Input from "../../components/layouts/Inputs/input";
import { validateEmail } from "../../utils/helper";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";


const Login = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [invalidField, setInvalidField] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);

  const { updateUser } = useContext(UserContext);

  const navigate = useNavigate();

  // Handle Login Form Submit
  const handleLogin = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    if (!validateEmail(email)) {
      setError("Please enter a valid email address.");
      setInvalidField("email");
      emailRef.current?.focus();
      return;
    }

    if (!password) {
      setError("Please enter the password");
      setInvalidField("password");
      passwordRef.current?.focus();
      return;
    }

    setInvalidField(null);
    setError("");
    submittingRef.current = true;
    setIsSubmitting(true);

    // Login API Call
    try {
      const response = await axiosInstance.post(API_PATHS.AUTH.LOGIN, {
        email,
        password,
      });

      const { token, user } = response.data;

      if (token) {
        localStorage.setItem("token", token);
        updateUser(user);
        navigate("/dashboard");
      }
    } catch (error) {
      if (error.response && error.response.data.message) {
        setError(error.response.data.message);
      } else {
        setError("Something went wrong. Please try again.");
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };
  return (
    <AuthLayout>
      <div className="lg:w-[70%] h-3/4 md:h-full flex flex-col justify-center">
        <h1 className="text-xl font-semibold text-black dark:text-white">Welcome Back</h1>

        <p className="text-xs text-slate-700 dark:text-slate-300 mt-[5px] mb-6">
          Please enter your details to log in
        </p>

        <form onSubmit={handleLogin} noValidate>
          <Input
            value={email}
            onChange={({ target }) => {
              setEmail(target.value);
              if (invalidField === "email") {
                setInvalidField(null);
                setError(null);
              }
            }}
            label="Email Address"
            placeholder="rishu@example.com"
            type="text"
            name="email"
            required
            ariaInvalid={invalidField === "email"}
            ariaDescribedBy={invalidField === "email" && error ? "login-form-error" : undefined}
            inputRef={emailRef}
            disabled={isSubmitting}
            autoComplete="email"
          />

          <Input
            value={password}
            onChange={({ target }) => {
              setPassword(target.value);
              if (invalidField === "password") {
                setInvalidField(null);
                setError(null);
              }
            }}
            label="Password"
            placeholder="Min 8 characters"
            type="password"
            name="password"
            required
            ariaInvalid={invalidField === "password"}
            ariaDescribedBy={invalidField === "password" && error ? "login-form-error" : undefined}
            inputRef={passwordRef}
            disabled={isSubmitting}
            autoComplete="current-password"
          />

          {error && (
            <p
              id="login-form-error"
              role="alert"
              className="flex items-center gap-1.5 text-red-600 dark:text-red-400 text-xs pb-2.5"
            >
              <LuTriangleAlert className="text-sm shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <button type="submit" disabled={isSubmitting} className="btn-primary">
            {isSubmitting ? "Logging in..." : "Login"}
          </button>

          <p className="text-[13px] text-slate-800 dark:text-slate-300 mt-3">
            Don't have an account?{" "}
            <Link
              className="font-medium text-purple-700 dark:text-purple-400 hover:text-purple-800 dark:hover:text-purple-300 underline rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              to="/singUp"
            >
              Sign Up
            </Link>
          </p>
        </form>
      </div>
    </AuthLayout>
  );
};

export default Login;
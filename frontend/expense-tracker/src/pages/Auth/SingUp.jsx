import { useState, useContext, useRef } from "react";
import AuthLayout from "../../components/layouts/AuthLayout";
import { Link, useNavigate } from "react-router-dom";
import { LuTriangleAlert } from "react-icons/lu";
import Input from "../../components/layouts/Inputs/input";
import ProfilePhotoSelector from "../../components/layouts/Inputs/ProfilePhotoSelector";
import { validateEmail } from "../../utils/helper";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";
import uploadImage from "../../utils/uploadImage";
import { CURRENCY_OPTIONS } from "../../utils/data";

const SignUp = () => {
  const [profilePic, setProfilePic] = useState(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [error, setError] = useState(null);
  const [invalidField, setInvalidField] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const fullNameRef = useRef(null);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);

  const { updateUser } = useContext(UserContext);

  const navigate = useNavigate();

  // Handle Sign Up Form Submit
  const handleSignUp = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    let profileImageUrl = "";

    if (!fullName) {
      setError("Please enter your full name.");
      setInvalidField("fullName");
      fullNameRef.current?.focus();
      return;
    }

    if (!validateEmail(email)) {
      setError("Please enter a valid email address.");
      setInvalidField("email");
      emailRef.current?.focus();
      return;
    }

    if (!password) {
      setError("Please enter your password.");
      setInvalidField("password");
      passwordRef.current?.focus();
      return;
    }

    setInvalidField(null);
    setError("");
    submittingRef.current = true;
    setIsSubmitting(true);

    // SignUp API Call
    try {
      let uploadClaimToken;

      // Upload image if present
      if (profilePic) {
        const imgUploadRes = await uploadImage(profilePic);
        profileImageUrl = imgUploadRes.imageUrl || "";
        if (imgUploadRes.uploadClaimToken) {
          uploadClaimToken = imgUploadRes.uploadClaimToken;
        }
      }

      const payload = {
        fullName,
        email,
        password,
        profileImageUrl,
        currency,
      };
      if (uploadClaimToken) {
        payload.uploadClaimToken = uploadClaimToken;
      }

      const response = await axiosInstance.post(
        API_PATHS.AUTH.REGISTER,
        payload
      );

      const { token, user } = response.data;

      if (token) {
        localStorage.setItem("token", token);
        updateUser(user);
        navigate("/dashboard");
      }
    } catch (error) {
      if (
        error.response &&
        error.response.data?.message
      ) {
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
      <div className="lg:w-[100%] h-auto md:h-full mt-10 md:mt-0 flex flex-col justify-center">
        <h1 className="text-xl font-semibold text-black dark:text-white">
          Create an Account
        </h1>

        <p className="text-xs text-slate-700 dark:text-slate-300 mt-[5px] mb-6">
          Join us today by entering your details below.
        </p>

        <form onSubmit={handleSignUp} noValidate>
          <ProfilePhotoSelector
            image={profilePic}
            setImage={setProfilePic}
            disabled={isSubmitting}
          />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Input
              value={fullName}
              onChange={({ target }) => {
                setFullName(target.value);
                if (invalidField === "fullName") {
                  setInvalidField(null);
                  setError(null);
                }
              }}
              label="Full Name"
              placeholder="Rishu"
              type="text"
              name="fullName"
              required
              ariaInvalid={invalidField === "fullName"}
              ariaDescribedBy={invalidField === "fullName" && error ? "signup-form-error" : undefined}
              inputRef={fullNameRef}
              disabled={isSubmitting}
              autoComplete="name"
            />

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
              ariaDescribedBy={invalidField === "email" && error ? "signup-form-error" : undefined}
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
              placeholder="Min 8 Characters"
              type="password"
              name="password"
              required
              ariaInvalid={invalidField === "password"}
              ariaDescribedBy={invalidField === "password" && error ? "signup-form-error" : undefined}
              inputRef={passwordRef}
              disabled={isSubmitting}
              autoComplete="new-password"
            />

            <div>
              <label
                htmlFor="signup-currency"
                className="text-[13px] text-slate-800 dark:text-slate-300"
              >
                Currency
              </label>

              <div className="input-box">
                <select
                  id="signup-currency"
                  value={currency}
                  disabled={isSubmitting}
                  onChange={({ target }) => setCurrency(target.value)}
                  className="w-full bg-transparent outline-none cursor-pointer disabled:cursor-not-allowed text-slate-800 dark:text-slate-100"
                >
                  {CURRENCY_OPTIONS.map((item) => (
                    <option
                      key={item.code}
                      value={item.code}
                      className="bg-white text-black dark:bg-slate-900 dark:text-slate-100"
                    >
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {error && (
            <p
              id="signup-form-error"
              role="alert"
              className="flex items-center gap-1.5 text-red-600 dark:text-red-400 text-xs pb-2.5"
            >
              <LuTriangleAlert className="text-sm shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="btn-primary"
          >
            {isSubmitting ? "Creating Account..." : "Sign Up"}
          </button>

          <p className="text-[13px] text-slate-800 dark:text-slate-300 mt-3">
            Already have an account?{" "}
            <Link
              className="font-medium text-purple-700 dark:text-purple-400 hover:text-purple-800 dark:hover:text-purple-300 underline rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              to="/login"
            >
              Login
            </Link>
          </p>
        </form>
      </div>
    </AuthLayout>
  );
};

export default SignUp;
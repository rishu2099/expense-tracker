import { useId, useState } from "react";
import { FaRegEye, FaRegEyeSlash } from "react-icons/fa";

const Input = ({
  id,
  name,
  value,
  onChange,
  placeholder,
  label,
  type,
  step,
  min,
  maxLength,
  required = false,
  disabled = false,
  autoComplete,
  ariaInvalid = false,
  ariaDescribedBy,
  inputRef,
}) => {
  const generatedId = useId();
  const inputId = id || generatedId;
  const [showPassword, setShowPassword] = useState(false);

  const toggleShowPassword = () => {
    if (disabled) return;
    setShowPassword(!showPassword);
  };

  const resolvedStep =
    step !== undefined ? step : type === "number" ? "any" : undefined;
  const isInvalid = ariaInvalid === true || ariaInvalid === "true";

  return (
    <div>
      <label
        htmlFor={inputId}
        className="text-[13px] text-slate-800 dark:text-slate-300"
      >
        {label}
      </label>

      <div className={`input-box${isInvalid ? " input-box--error" : ""}`}>
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type={
            type === "password"
              ? showPassword
                ? "text"
                : "password"
              : type
          }
          placeholder={placeholder}
          className="w-full bg-transparent outline-none text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 disabled:cursor-not-allowed"
          value={value}
          step={resolvedStep}
          min={min}
          maxLength={maxLength}
          required={required || undefined}
          disabled={disabled}
          autoComplete={autoComplete}
          aria-invalid={isInvalid ? "true" : undefined}
          aria-describedby={ariaDescribedBy || undefined}
          inputMode={type === "number" ? "decimal" : undefined}
          onChange={(e) => onChange(e)}
        />

        {type === "password" && (
          <button
            type="button"
            disabled={disabled}
            aria-label={showPassword ? "Hide password" : "Show password"}
            onClick={toggleShowPassword}
            className="icon-glow-btn cursor-pointer shrink-0 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {showPassword ? (
              <FaRegEye size={20} className="text-primary" />
            ) : (
              <FaRegEyeSlash size={20} className="text-slate-500 dark:text-slate-400" />
            )}
          </button>
        )}
      </div>
    </div>
  );
};

export default Input;
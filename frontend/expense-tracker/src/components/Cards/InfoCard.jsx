import { useContext } from "react";
import { UserContext } from "../../context/UserContext";
import { formatAmount } from "../../utils/helper";

const COLOR_ORB_VARIANT_MAP = {
  "bg-primary": "summary-orb-icon--purple",
  "bg-orange-500": "summary-orb-icon--orange",
  "bg-red-500": "summary-orb-icon--red",
};

const InfoCard = ({ icon, label, value, color }) => {
  const { user } = useContext(UserContext);

  const numericValue =
    typeof value === "string"
      ? Number(value.replace(/,/g, ""))
      : Number(value);

  const orbVariantClass =
    COLOR_ORB_VARIANT_MAP[color] || color || "summary-orb-icon--purple";

  return (
    <div className="card-hover flex gap-6 bg-white dark:bg-[#141224] p-6 rounded-2xl shadow-md shadow-gray-100 dark:shadow-none border border-gray-200/50 dark:border-slate-800/80">
      <div
        className={`summary-orb-icon ${orbVariantClass} w-14 h-14 shrink-0 text-[26px] text-white`}
      >
        <span className="relative z-10 flex items-center justify-center">
          {icon}
        </span>
      </div>

      <div>
        <h2 className="text-sm text-gray-500 dark:text-slate-400 mb-1">{label}</h2>
        <span className="text-[22px] text-slate-900 dark:text-white">
          {formatAmount(numericValue, user?.currency)}
        </span>
      </div>
    </div>
  );
};

export default InfoCard;
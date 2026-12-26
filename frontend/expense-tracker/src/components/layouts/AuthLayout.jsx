import CARD_2 from "../../assets/images/card-2.png";
import { LuTrendingUpDown } from "react-icons/lu";
import ScrollReveal from "../common/ScrollReveal";

const AuthLayout = ({ children }) => {
  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
      <div className="w-full md:min-h-screen md:w-[60vw] px-6 sm:px-12 pt-6 pb-8 md:pt-8 md:pb-12 flex flex-col">
        <span className="text-lg font-medium text-black dark:text-white">Expense Tracker</span>

        <main className="mt-6 md:mt-0 md:flex-1 flex flex-col md:justify-center">{children}</main>
      </div>

      <div className="flex flex-col justify-start md:justify-center gap-5 md:gap-8 w-full md:w-[40vw] md:min-h-screen md:max-h-screen md:sticky md:top-0 overflow-hidden px-6 py-7 sm:px-10 md:p-7 lg:p-10 relative bg-gradient-to-br from-[#f6f2ff] via-[#ede6fe] to-[#e2d4fc] dark:from-[#0c0a18] dark:via-[#14102b] dark:to-[#1b1438] border-t md:border-t-0 md:border-l border-purple-200/60 dark:border-purple-500/15">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_70%_25%,rgba(135,92,245,0.16),transparent_55%),radial-gradient(circle_at_20%_85%,rgba(124,77,255,0.12),transparent_50%)] dark:bg-[radial-gradient(circle_at_70%_25%,rgba(135,92,245,0.22),transparent_55%),radial-gradient(circle_at_20%_85%,rgba(91,53,213,0.18),transparent_50%)]"
        />

        <div
          aria-hidden="true"
          className="pointer-events-none w-52 h-52 rounded-[42px] bg-gradient-to-br from-purple-500/40 via-violet-500/30 to-indigo-500/15 dark:from-[#7c4dff]/35 dark:via-[#6d3df2]/22 dark:to-transparent absolute -top-10 -left-8"
        />

        <div
          aria-hidden="true"
          className="pointer-events-none w-48 h-56 rounded-[44px] border-[18px] border-purple-500/25 dark:border-[#9b74ff]/20 absolute top-[28%] -right-12"
        />

        <div
          aria-hidden="true"
          className="pointer-events-none w-52 h-52 rounded-[42px] bg-gradient-to-tr from-violet-500/35 via-purple-500/25 to-transparent dark:from-[#5b35d5]/35 dark:via-[#875cf5]/18 dark:to-transparent absolute -bottom-10 -left-8"
        />

        <ScrollReveal variant="soft-scale" delay={80} className="relative z-20 w-full">
          <StatsInfoCard
            icon={<LuTrendingUpDown />}
            label="Track Your Income & Expenses"
            value="430,000"
          />
        </ScrollReveal>

        <ScrollReveal
          variant="soft-scale"
          delay={180}
          className="relative z-20 w-full max-w-[460px] mx-auto"
        >
          <div className="rounded-[22px] p-2.5 lg:p-3 bg-[#ddd2fe]/80 dark:bg-[#1a1632]/90 backdrop-blur-md border border-purple-300/90 dark:border-purple-400/20 shadow-[0_22px_50px_-14px_rgba(135,92,245,0.26)] dark:shadow-[0_24px_55px_-12px_rgba(0,0,0,0.65)] ring-1 ring-inset ring-white/80 dark:ring-white/10">
            <img
              src={CARD_2}
              alt="Monthly transaction analytics preview"
              className="w-full h-auto block object-contain rounded-xl ring-1 ring-purple-200/70 dark:ring-0 dark:brightness-[0.97] dark:contrast-[1.03]"
            />
          </div>
        </ScrollReveal>
      </div>
    </div>
  );
};

const StatsInfoCard = ({ icon, label, value }) => {
  return (
    <div className="auth-float-card flex items-center gap-4 lg:gap-5 bg-white/90 dark:bg-[#191531]/85 backdrop-blur-md px-5 py-4 rounded-2xl shadow-[0_14px_34px_-10px_rgba(109,61,242,0.18)] dark:shadow-[0_16px_38px_-12px_rgba(0,0,0,0.6)] border border-purple-200/75 dark:border-purple-400/20 ring-1 ring-inset ring-white/70 dark:ring-white/5 z-10">
      <div className="summary-orb-icon summary-orb-icon--purple w-12 h-12 shrink-0 text-[24px] text-white">
        <span className="relative z-10 flex items-center justify-center">{icon}</span>
      </div>

      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-0.5">{label}</p>

        <span className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">{value}</span>
      </div>
    </div>
  );
};

export default AuthLayout;


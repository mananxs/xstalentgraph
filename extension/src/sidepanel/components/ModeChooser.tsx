export type Mode = "naukri" | "shine" | "linkedin";

/** First screen after connecting: which site is this session for? The panel then shows only that site's tools. */
export default function ModeChooser({ onPick }: { onPick: (m: Mode) => void }) {
  return (
    <div className="space-y-3 pt-2">
      <div>
        <h1 className="text-base font-semibold">Where are you sourcing today?</h1>
        <p className="text-[12px] text-slate-600">Pick one. You can switch any time from the top of the panel.</p>
      </div>
      <button onClick={() => onPick("naukri")} className="w-full rounded-xl border border-indigo-200 bg-white p-3 text-left shadow-sm hover:border-indigo-400">
        <b className="block text-sm text-indigo-800">Naukri (Resdex)</b>
        <span className="text-[12px] text-slate-600">Fill the Resdex search from your job, and score the candidates you view live.</span>
      </button>
      <button onClick={() => onPick("shine")} className="w-full rounded-xl border border-orange-200 bg-white p-3 text-left shadow-sm hover:border-orange-400">
        <b className="block text-sm text-orange-800">Shine Recruiter</b>
        <span className="text-[12px] text-slate-600">Source from your signed-in Shine Recruiter session: XS-Hunt fills the search from your job, reads the cards and scores them.</span>
      </button>
      <button onClick={() => onPick("linkedin")} className="w-full rounded-xl border border-sky-200 bg-white p-3 text-left shadow-sm hover:border-sky-400">
        <b className="block text-sm text-sky-800">LinkedIn</b>
        <span className="text-[12px] text-slate-600">Search LinkedIn for your job, send the people you see to XS-Hunt, and capture full profiles of the best ones.</span>
      </button>
    </div>
  );
}

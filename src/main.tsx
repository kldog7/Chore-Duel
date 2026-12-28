import { render } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { configured, rpc, signIn, type State } from "./api";
import { Crowning, Duel } from "./duel";
import { onBack, onResume, scheduleReminders, syncPartnerAlerts } from "./native";
import { History, Prizes, Settings } from "./pages";
import { Setup } from "./setup";
import "@fontsource-variable/outfit";
import "@fontsource-variable/plus-jakarta-sans";
import "./style.css";

const TABS = [["duel", "Duel"], ["prizes", "Prizes"], ["history", "History"], ["settings", "Settings"]] as const;
type Tab = (typeof TABS)[number][0];
const SEEN = "chore-duel-seen-week";

function Main() {
  const [state, setState] = useState<State | null | undefined>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("duel");
  // Kept per household, because a new household counts its weeks from 1 again.
  const seenKey = `${SEEN}-${state?.household.join_code}`;
  const seen = Number(localStorage.getItem(seenKey) ?? -1);
  const [, redraw] = useState(0);
  const markSeen = (n: number) => { localStorage.setItem(seenKey, String(n)); redraw((x) => x + 1); };

  // Only the newest request may update the screen, so a slow poll can't undo a save.
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++latest.current;
    try {
      await signIn();
      const next = await rpc<State | null>("get_state");
      if (id !== latest.current) return;
      setState(next); setError("");
      if (next) { scheduleReminders(next); syncPartnerAlerts(next); }
    } catch (e) { if (id === latest.current) setError((e as Error).message); }
  }, []);

  useEffect(() => {
    if (!configured) return;
    refresh();
    const stop = onResume(refresh);
    const timer = setInterval(() => document.visibilityState === "visible" && refresh(), 10_000);
    return () => { stop(); clearInterval(timer); };
  }, []);

  const last = state?.history[0];
  // Someone who has just joined shouldn't be shown a week they weren't here for.
  useEffect(() => { if (state && seen < 0) markSeen(last?.number ?? 0); }, [state, seen]);
  const crowning = state && last && seen >= 0 && last.number > seen ? last : null;

  useEffect(() => onBack(() => {
    const open = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].pop();
    if (open) { open.dispatchEvent(new Event("cancel", { cancelable: true })); return true; }
    if (tab !== "duel") { setTab("duel"); return true; }
    return false;
  }), [tab]);

  if (!configured) return <main class="splash"><h1>Chore Duel</h1><p>This copy was built without a server address. Follow SETUP.md, then install the APK from the releases page.</p></main>;
  if (state === undefined) return (
    <main class="splash"><h1>Chore Duel</h1>
      {error ? <><p>{error}</p><button class="primary" onClick={refresh}>Try again</button></> : <p>Loading the scoreboard…</p>}
    </main>
  );
  if (state === null) return <Setup onDone={refresh} />;

  return (
    <>
      <main>
        {error && <p class="error" role="alert">{error}</p>}
        {tab === "duel" && <Duel state={state} refresh={refresh} goTo={setTab} />}
        {tab === "prizes" && <Prizes state={state} refresh={refresh} />}
        {tab === "history" && <History state={state} refresh={refresh} />}
        {tab === "settings" && <Settings state={state} refresh={refresh} />}
      </main>
      <nav>{TABS.map(([id, label]) =>
        <button aria-current={tab === id ? "page" : undefined} onClick={() => { setTab(id); scrollTo(0, 0); }}>{label}</button>)}
      </nav>
      {crowning && <Crowning key={crowning.id} week={crowning} state={state} onClose={() => markSeen(crowning.number)} />}
    </>
  );
}

render(<Main />, document.getElementById("app")!);

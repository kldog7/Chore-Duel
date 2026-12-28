import { useEffect, useState } from "preact/hooks";
import { CATEGORIES, rpc, serverKey, serverUrl, type State } from "./api";
import { alertStatus, allowAlerts, isNative, onResume, share, testAlert } from "./native";
import { ErrorNote, ResetPicker, Sheet, useAction } from "./ui";

type Props = { state: State; refresh: () => Promise<void> };
const APK = "https://github.com/kldog7/Chore-Duel/releases/latest/download/chore-duel.apk";
const IDEAS = ["Breakfast in bed", "Winner picks the takeaway", "Full control of the remote", "A 30 minute massage",
  "One chore-free day", "Loser does the winner's worst chore", "Sleep in while I handle everything", "Pick the next date night"];

export function Prizes({ state, refresh }: Props) {
  const [text, setText] = useState("");
  const { busy, error, run } = useAction();
  const { prizes, week, names } = state;
  const add = (t: string) => run(async () => { await rpc("add_prize", { p_text: t }); setText(""); await refresh(); });
  const missing = 3 - prizes.length;
  const ideas = IDEAS.filter((i) => !prizes.some((p) => p.text === i));
  return (
    <>
      <h1>Prizes</h1>
      <section class="vault">
        <div class={week.sealed ? "envelope still" : "envelope still blank"}><i class={week.sealed ? "wax" : "wax empty"} aria-hidden="true" /></div>
        <p>{week.sealed ? "One of these is sealed for this week. Nobody finds out which until the winner opens it."
          : `Add ${missing} more ${missing === 1 ? "prize" : "prizes"} and one gets drawn and sealed in secret.`}</p>
      </section>
      <form class="inline" onSubmit={(e) => { e.preventDefault(); if (text.trim()) add(text); }}>
        <label>New prize<input value={text} maxLength={80} placeholder="Winner picks the movie" onInput={(e) => setText(e.currentTarget.value)} /></label>
        <button class="primary" disabled={busy || !text.trim()}>Add</button>
      </form>
      <ErrorNote text={error} />
      <div class="chips">{ideas.slice(0, 5).map((i) => <button disabled={busy} onClick={() => add(i)}>{i}</button>)}</div>
      <ul class="plain">{prizes.map((p) => <li>
        <span><strong>{p.text}</strong><small>From {names[p.slot]}</small></span>
        <button class="quiet" disabled={busy} aria-label={`Remove ${p.text}`}
          onClick={() => run(async () => { await rpc("delete_prize", { p_id: p.id }); await refresh(); })}>Remove</button>
      </li>)}</ul>
    </>
  );
}

export function History({ state, refresh }: Props) {
  const { history, names } = state;
  const [clearing, setClearing] = useState(false);
  const owed = history.filter((w) => w.prize && !w.claimed).length;
  const { busy, error, run } = useAction();
  const wins = (s: string) => history.filter((w) => w.winner === s).length;
  let streak = 0;
  while (history[streak] && history[streak].winner !== "TIE" && history[streak].winner === history[0].winner) streak++;
  const date = (d: string) => new Date(d).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
  return (
    <>
      <h1>History</h1>
      {!history.length ? <p class="lead">Finished weeks show up here, along with any prizes still owed.</p> : <>
        <section class="scores tally">
          <div class="a"><b>{wins("A")}</b><span>{names.A}</span></div>
          <div class="b"><b>{wins("B")}</b><span>{names.B ?? "No opponent"}</span></div>
        </section>
        {streak > 1 && <p class="verdict">{names[history[0].winner as "A" | "B"]} has won {streak} in a row</p>}
        <ErrorNote text={error} />
        <ul class="plain">{history.map((w) => <li class="week">
          <span>
            <strong>Week {w.number}: {w.winner === "TIE" ? "tie" : `${names[w.winner]} won`}</strong>
            <small>{date(w.starts_at)} to {date(w.closed_at)}, {w.score_a} to {w.score_b}</small>
            {w.prize && <small>Prize: {w.prize}</small>}
          </span>
          {w.prize && <label class="check"><input type="checkbox" checked={w.claimed} disabled={busy}
            onChange={(e) => { const p_claimed = e.currentTarget.checked; run(async () => { await rpc("set_claimed", { p_week: w.id, p_claimed }); await refresh(); }); }} />Claimed</label>}
        </li>)}</ul>
        <button class="quiet danger" onClick={() => setClearing(true)}>Clear history</button>
      </>}
      {clearing && <Sheet title="Clear history?" onClose={() => setClearing(false)}>
        <p class="lead">This deletes every finished week and the win tally, for both of you. This week's scores and your prizes stay.</p>
        {owed > 0 && <p>{owed === 1 ? "One prize hasn't" : `${owed} prizes haven't`} been claimed yet.</p>}
        <p class="hint">This can't be undone.</p>
        <ErrorNote text={error} />
        <button class="primary destroy" disabled={busy} onClick={() => run(async () => { await rpc("clear_history"); setClearing(false); await refresh(); })}>{busy ? "Clearing…" : "Clear history"}</button>
        <button class="quiet" onClick={() => setClearing(false)}>Keep it</button>
      </Sheet>}
    </>
  );
}

const EMOJI = ["💻", "👶", "🚗", "🛒", "📚", "💪", "🎨", "🛠️", "🌱", "🐶", "💰", "🏠"];

function Categories({ state, refresh }: Props) {
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState(EMOJI[0]);
  const { busy, error, run } = useAction();
  return (
    <section class="card">
      <h2>Your categories</h2>
      <p class="hint">Both of you can use these, and the AI picks them when they fit. The built-in ones ({Object.values(CATEGORIES).map(([label]) => label).join(", ")}) are always there.</p>
      {state.categories.length > 0 && <ul class="plain">{state.categories.map((c) => <li key={c.id}>
        <strong>{c.emoji} {c.name}</strong>
        <button class="quiet" disabled={busy} aria-label={`Remove ${c.name}`}
          onClick={() => run(async () => { await rpc("remove_category", { p_id: c.id }); await refresh(); })}>Remove</button>
      </li>)}</ul>}
      <form onSubmit={(e) => {
        e.preventDefault();
        run(async () => { await rpc("add_category", { p_name: name, p_emoji: emoji }); setName(""); await refresh(); });
      }}>
        <div class="emoji-grid" role="group" aria-label="Icon">{EMOJI.map((e) =>
          <button type="button" aria-pressed={e === emoji} onClick={() => setEmoji(e)}>{e}</button>)}</div>
        <div class="inline">
          <label>New category<input value={name} maxLength={24} placeholder="Coding" onInput={(e) => setName(e.currentTarget.value)} /></label>
          <button class="primary" disabled={busy || !name.trim()}>Add</button>
        </div>
      </form>
      <ErrorNote text={error} />
    </section>
  );
}

function Notifications() {
  const [status, setStatus] = useState<{ allowed: boolean; instant: boolean; checked: number } | null>(null);
  const { busy, error, run } = useAction();
  const load = () => alertStatus().then(setStatus, () => {});
  useEffect(() => { load(); return onResume(load); }, []);
  if (!status) return null;
  return (
    <section class="card">
      <h2>Notifications</h2>
      {status.allowed ? <>
        <p>On for this phone. You'll hear about your partner's chores, not your own.</p>
        {status.instant ? <p class="hint">Alerts arrive straight away, even when the app is closed.</p> : <p class="hint">Quick while the app is open. When it's closed, this phone looks about every 15 minutes{status.checked
          ? `, last at ${new Date(status.checked).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}` : ""}.</p>}
        <ErrorNote text={error} />
        <button class="secondary" disabled={busy} onClick={() => run(testAlert)}>Send a test alert</button>
      </> : <>
        <p>This phone is blocking notifications from Chore Duel.</p>
        <ErrorNote text={error} />
        <button class="primary" disabled={busy} onClick={() => run(async () => { await allowAlerts(); await load(); })}>Turn on notifications</button>
      </>}
    </section>
  );
}

export function Settings({ state, refresh }: Props) {
  const { household: h, names, me } = state;
  const [name, setName] = useState(names[me]!);
  const [reset, setReset] = useState({ dow: h.reset_dow, time: h.reset_time });
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const code = `${h.join_code.slice(0, 4)}-${h.join_code.slice(4)}`;
  const ends = new Date(state.week.ends_at).toLocaleString("en-AU", { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const yaml = `rest:
  - resource: ${serverUrl}/rest/v1/rpc/ha_scoreboard
    method: POST
    headers:
      apikey: ${serverKey}
      Content-Type: application/json
    payload: '{"p_token":"${h.ha_token}"}'
    scan_interval: 60
    sensor:
      - name: Chore Duel
        unique_id: chore_duel
        value_template: "{{ value_json.leader }}"
        json_attributes: [week, ends_at, player_a, player_b, score_a, score_b, last_week, last_winner, last_prize]`;
  return (
    <>
      <h1>Settings</h1>
      <section class="card">
        <h2>Household code</h2>
        <p class="code">{code}</p>
        <p class="hint">Use it to add your partner, or to get back in after changing phones. Anyone with it can take a seat, so keep it between you.</p>
        <button class="secondary" onClick={() => share(`Chore Duel is on. Install it: ${APK}\nThen join with code ${code}`)}>Share app and code</button>
      </section>
      <form class="card" onSubmit={(e) => {
        e.preventDefault();
        run(async () => { await rpc("update_settings", { p_name: name, p_reset_dow: reset.dow, p_reset_time: reset.time }); await refresh(); setSaved(true); });
      }}>
        <h2>The duel</h2>
        <label>Your name<input value={name} maxLength={20} onInput={(e) => { setName(e.currentTarget.value); setSaved(false); }} /></label>
        <ResetPicker {...reset} onChange={(dow, time) => { setReset({ dow, time }); setSaved(false); }} />
        <p class="hint">This week ends {ends}.</p>
        <ErrorNote text={error} />
        <button class="primary" disabled={busy || !name.trim()}>{busy ? "Saving…" : saved ? "Saved" : "Save changes"}</button>
      </form>
      {isNative && <Notifications />}
      <Categories state={state} refresh={refresh} />
      <details class="card">
        <summary>Home Assistant scoreboard</summary>
        <p class="hint">Add this to configuration.yaml and restart. It can only read the score.</p>
        <pre>{yaml}</pre>
        <button class="secondary" onClick={() => share(yaml)}>Share this text</button>
      </details>
    </>
  );
}

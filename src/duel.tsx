import { useEffect, useState } from "preact/hooks";
import { CATEGORIES, rpc, score, type Category, type Chore, type CustomCategory, type Draft, type PastWeek, type Slot, type State } from "./api";
import { Confetti, ErrorNote, Points, Sheet, useAction } from "./ui";

type Refresh = () => Promise<void>;
const IDEAS = ["Took the bins out", "Cooked dinner and did the dishes", "Mowed the lawn", "Folded two loads of washing", "Cleaned the bathroom"];
const other = (s: Slot): Slot => (s === "A" ? "B" : "A");
const total = (chores: Chore[], slot: Slot) => chores.filter((c) => c.slot === slot).reduce((n, c) => n + c.points, 0);
const dayLabel = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "short" });

function timeLeft(iso: string) {
  const mins = Math.max(0, Math.floor((new Date(iso).getTime() - Date.now()) / 60_000));
  const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24;
  if (d) return `${d} ${d === 1 ? "day" : "days"} ${h} h left`;
  return h ? `${h} h ${mins % 60} min left` : `${mins} min left`;
}

function Rope({ a, b }: { a: number; b: number }) {
  const lead = a + b ? (b - a) / (a + b) : 0;           // -1: A has pulled it all the way
  const x = 160 + Math.max(-0.85, Math.min(0.85, lead)) * 130;
  return (
    <svg class="rope" viewBox="0 0 320 56" aria-hidden="true">
      <line x1="160" y1="6" x2="160" y2="50" class="mark" />
      <line x1="4" y1="28" x2="316" y2="28" class="strand" />
      <line x1="4" y1="28" x2="316" y2="28" class="twist" />
      <g style={{ transform: `translateX(${x}px)` }} class="knot">
        <path d="M-7 28 L0 54 L7 28 Z" class="flag" />
        <circle cy="28" r="10" />
      </g>
    </svg>
  );
}

export function Duel({ state, refresh, goTo }: { state: State; refresh: Refresh; goTo: (tab: "prizes" | "settings") => void }) {
  const { me, names, chores, week } = state;
  const [text, setText] = useState("");
  const [drafts, setDrafts] = useState<{ items: Draft[]; scoring: string | null } | null>(null);
  const [open, setOpen] = useState<Chore | null>(null);
  const [ending, setEnding] = useState(false);
  const ai = useAction();
  const a = total(chores, "A"), b = total(chores, "B");
  const lead = Math.abs(a - b);
  const rival = names[other(me)];
  const contested = chores.filter((c) => c.slot === me && c.challenge_state === "open");
  const days = new Map<string, Chore[]>();
  for (const c of chores) days.set(dayLabel(c.created_at), [...(days.get(dayLabel(c.created_at)) ?? []), c]);

  const submit = () => ai.run(async () => {
    const { scoring_id, chores } = await score(text);
    setDrafts({ scoring: scoring_id, items: chores.map((c, i) => ({ ...c, aiPoints: c.points, ai_index: i })) });
  });
  const byHand = () => setDrafts({ scoring: null, items: [{ title: text.trim().slice(0, 80), category: "CLEANING", minutes: 15, points: 15 }] });

  return (
    <>
      <section class="board">
        <div class="row small"><span>Week {week.number}</span><span>{timeLeft(week.ends_at)}</span></div>
        <div class="scores">
          <div class="a"><b>{a}</b><span>{names.A}</span></div>
          <div class="b"><b>{b}</b><span>{names.B ?? "Waiting…"}</span></div>
        </div>
        <Rope a={a} b={b} />
        <p class="verdict">{lead === 0 ? (a ? "Dead even" : "Nobody has pulled yet") : `${names[a > b ? "A" : "B"]} leads by ${lead}`}</p>
        <button class="seal-line" onClick={() => goTo("prizes")}>
          <i class={week.sealed ? "wax" : "wax empty"} aria-hidden="true" />
          {week.sealed ? "This week's prize is sealed" : "Add prizes to seal one for this week"}
        </button>
      </section>

      {!rival && <section class="card notice"><p>You need an opponent. Send them the app and your code.</p>
        <button class="secondary" onClick={() => goTo("settings")}>Show my code</button></section>}

      {contested.map((c) => <button class="card notice contested" onClick={() => setOpen(c)}>
        <span><strong>{rival} challenged "{c.title}"</strong><br />They say {c.challenge_points}, you logged {c.points}.</span><span>Answer</span>
      </button>)}

      <section class={`log ${me.toLowerCase()}`}>
        <label for="what">What did you get done, {names[me]}?</label>
        <textarea id="what" rows={2} maxLength={500} value={text} disabled={ai.busy} placeholder="Did the dishes, took the bins out and mowed"
          onInput={(e) => setText(e.currentTarget.value)} />
        {!text && <div class="chips">{IDEAS.map((i) => <button onClick={() => setText(i)}>{i}</button>)}</div>}
        <ErrorNote text={ai.error} />
        <div class="row">
          <button class="quiet" onClick={byHand} disabled={ai.busy}>Enter points myself</button>
          <button class="primary mine" disabled={ai.busy || text.trim().length < 2} onClick={submit}>{ai.busy ? "Scoring…" : "Score it"}</button>
        </div>
      </section>

      {!chores.length && <section class="empty"><img src="./img/empty.jpg" alt="" />
        <p>No chores logged this week. The first one takes the lead.</p></section>}
      {[...days].map(([day, list]) => <section>
        <h3>{day}</h3>
        <ul class="feed">{list.map((c) => <li><button onClick={() => setOpen(c)} class={c.slot.toLowerCase()}>
          <span class="emoji" aria-hidden="true">{c.custom?.emoji ?? CATEGORIES[c.category][1]}</span>
          <span class="what"><strong>{c.title}</strong><small>{names[c.slot]}, {c.minutes} min{badge(c)}</small></span>
          <b>{c.points}</b>
        </button></li>)}</ul>
      </section>)}

      {chores.length > 0 && <button class="quiet" onClick={() => setEnding(true)}>End the week early</button>}

      {ending && <EndSheet state={state} a={a} b={b} onClose={() => setEnding(false)}
        onEnded={async () => { setEnding(false); await refresh(); }} />}
      {drafts && <DraftSheet {...drafts} categories={state.categories} onClose={() => setDrafts(null)}
        onSaved={async () => { setDrafts(null); setText(""); await refresh(); }} />}
      {open && <ChoreSheet chore={open} state={state} onClose={() => setOpen(null)}
        onSaved={async () => { setOpen(null); await refresh(); }} />}
    </>
  );
}

function badge(c: Chore) {
  if (c.challenge_state === "open") return ", challenged";
  if (c.challenge_state) return ", settled after a challenge";
  if (c.ai_points === null) return ", scored by hand";
  if (c.points > c.ai_points) return `, raised from ${c.ai_points}`;
  return "";
}

function ChoreFields({ value, onChange, categories, lockPoints }:
  { value: Draft; onChange: (d: Draft) => void; categories: CustomCategory[]; lockPoints?: boolean }) {
  const set = (patch: Partial<Draft>) => onChange({ ...value, ...patch });
  return (
    <>
      <label>Chore<input value={value.title} maxLength={80} onInput={(e) => set({ title: e.currentTarget.value })} /></label>
      <div class="pair">
        <label>Category<select value={value.custom_id ?? value.category} onChange={(e) => {
          const picked = e.currentTarget.value;
          set(picked in CATEGORIES ? { category: picked as Category, custom_id: null } : { category: "ERRANDS", custom_id: picked });
        }}>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>)}
          {Object.entries(CATEGORIES).map(([k, [label, emoji]]) => <option key={k} value={k}>{emoji} {label}</option>)}</select></label>
        <label>Minutes<input type="number" inputMode="numeric" min={1} max={600} value={value.minutes || ""}
          onInput={(e) => set({ minutes: Number(e.currentTarget.value) })} /></label>
      </div>
      {lockPoints ? <p class="hint">Points are locked because this score was challenged.</p>
        : <Points label={`Points for ${value.title || "chore"}`} value={value.points} onChange={(points) => set({ points })} />}
    </>
  );
}
const valid = (d: Draft) => d.title.trim() && Number.isInteger(d.minutes) && d.minutes >= 1 && d.minutes <= 600;

function DraftSheet({ items: initial, scoring, categories, onClose, onSaved }:
  { items: Draft[]; categories: CustomCategory[]; scoring: string | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [items, setItems] = useState(initial);
  const { busy, error, run } = useAction();
  const sum = items.reduce((n, i) => n + i.points, 0);
  const save = () => run(async () => {
    await rpc("log_chores", {
      p_scoring: scoring,
      p_items: items.map(({ title, category, custom_id, minutes, points, ai_index }) => ({ title, category, custom_id, minutes, points, ai_index })),
    });
    await onSaved();
  });
  return (
    <Sheet title={scoring ? "The referee says" : "Enter it yourself"} onClose={onClose}>
      {items.map((item, i) => <fieldset key={item.ai_index ?? 0}>
        {item.reason && <p class="reason">{item.reason}</p>}
        <ChoreFields categories={categories} value={item} onChange={(d) => setItems(items.map((x, j) => (j === i ? d : x)))} />
        {item.aiPoints !== undefined && item.points > item.aiPoints &&
          <p class="hint">Your partner will see you raised this from {item.aiPoints}.</p>}
        {items.length > 1 && <button class="quiet" onClick={() => setItems(items.filter((_, j) => j !== i))}>Leave this one out</button>}
      </fieldset>)}
      <ErrorNote text={error} />
      <button class="primary" disabled={busy || !items.every(valid)} onClick={save}>{busy ? "Logging…" : `Log ${sum} ${sum === 1 ? "point" : "points"}`}</button>
    </Sheet>
  );
}

function ChoreSheet({ chore: c, state, onClose, onSaved }:
  { chore: Chore; state: State; onClose: () => void; onSaved: () => Promise<void> }) {
  const mine = c.slot === state.me;
  const [draft, setDraft] = useState<Draft>({ ...c, custom_id: c.custom?.id });
  // A removed category stays selectable on the chores that already use it.
  const categories = c.custom && !state.categories.some((k) => k.id === c.custom!.id) ? [c.custom, ...state.categories] : state.categories;
  const [offer, setOffer] = useState(Math.max(1, Math.min(c.points - 1, c.ai_points ?? Math.round(c.points * 0.7))));
  const { busy, error, run } = useAction();
  const act = (name: string, args: object = {}) => run(async () => { await rpc(name, { p_id: c.id, ...args }); await onSaved(); });

  if (mine && c.challenge_state === "open") {
    const middle = Math.round((c.points + c.challenge_points!) / 2);
    return <Sheet title={c.title} onClose={onClose}>
      <p class="lead">You logged {c.points}. {state.names[other(c.slot)]} thinks it's worth {c.challenge_points}.</p>
      <ErrorNote text={error} />
      <button class="primary" disabled={busy} onClick={() => act("answer_challenge", { p_accept: false })}>Meet in the middle at {middle}</button>
      <button class="secondary" disabled={busy} onClick={() => act("answer_challenge", { p_accept: true })}>Fair call, take {c.challenge_points}</button>
      <p class="hint">Unanswered challenges settle in the middle when the week ends.</p>
    </Sheet>;
  }
  if (mine) return <Sheet title="Edit chore" onClose={onClose}>
    <ChoreFields categories={categories} value={draft} onChange={setDraft} lockPoints={c.challenge_state !== null} />
    <ErrorNote text={error} />
    <button class="primary" disabled={busy || !valid(draft)} onClick={() => act("edit_chore",
      { p_title: draft.title, p_category: draft.category, p_custom: draft.custom_id ?? null, p_minutes: draft.minutes, p_points: draft.points })}>Save changes</button>
    <button class="quiet danger" disabled={busy} onClick={() => act("delete_chore")}>Delete chore</button>
  </Sheet>;
  return <Sheet title={c.title} onClose={onClose}>
    <p class="lead">{state.names[c.slot]} logged {c.points} points for {c.minutes} minutes.</p>
    {c.reason && <p class="reason">{c.reason}</p>}
    {c.ai_points !== null && c.ai_points !== c.points && <p class="hint">The referee said {c.ai_points}.</p>}
    {c.challenge_state === "open" && <p>You challenged this at {c.challenge_points}. Waiting for {state.names[c.slot]}.</p>}
    {c.challenge_state && c.challenge_state !== "open" && <p>Already settled after a challenge.</p>}
    {!c.challenge_state && c.points > 1 && <>
      <p>Too generous? Say what it's really worth.</p>
      <Points label="Your suggested points" max={c.points - 1} value={offer} onChange={setOffer} />
      <ErrorNote text={error} />
      <button class="secondary" disabled={busy} onClick={() => act("challenge_chore", { p_points: offer })}>Challenge at {offer}</button>
    </>}
  </Sheet>;
}

function EndSheet({ state, a, b, onClose, onEnded }:
  { state: State; a: number; b: number; onClose: () => void; onEnded: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const { names, week } = state;
  const [number] = useState(week.number);
  return (
    <Sheet title="End the week early?" onClose={onClose}>
      <p class="lead">{a === b ? "It's a tie right now, so nobody wins and the prize rolls over."
        : `${names[a > b ? "A" : "B"]} wins ${Math.max(a, b)} to ${Math.min(a, b)} and takes the prize.`}</p>
      <p class="hint">Scores go back to zero for both of you and a new week starts. This can't be undone.</p>
      <ErrorNote text={error} />
      <button class="primary" disabled={busy} onClick={() => run(async () => { await rpc("end_week_early", { p_week: number }); await onEnded(); })}>
        {busy ? "Ending…" : "End week and crown the winner"}</button>
      <button class="quiet" onClick={onClose}>Keep playing</button>
    </Sheet>
  );
}

export function Crowning({ week, state, onClose }: { week: PastWeek; state: State; onClose: () => void }) {
  const [opened, setOpened] = useState(false);
  const { names } = state;
  const tie = week.winner === "TIE";
  const winner = tie ? "" : names[week.winner as Slot];
  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);
  return (
    <Sheet title={`Week ${week.number}`} onClose={onClose}>
      <div class="crowning">
        {!tie && <Confetti />}
        <img src="./img/trophy.jpg" alt="" class="hero-img" />
        <h1>{tie ? "Dead heat" : `${winner} wins`}</h1>
        <p class="final"><span class="a">{names.A} {week.score_a}</span> <span class="b">{names.B ?? "No opponent"} {week.score_b}</span></p>
        <p class="hint">Biggest effort: {week.best.title}, {week.best.points} points by {names[week.best.slot]}</p>
        {tie ? <p>Nobody takes the prize. It rolls over to this week.</p>
          : !week.prize ? <p>The prize pool was empty, so it's bragging rights only.</p>
          : opened ? <div class="revealed" aria-live="polite"><small>{winner} gets</small><strong>{week.prize}</strong></div>
          : <button class="envelope" onClick={() => setOpened(true)}><i class="wax" aria-hidden="true" />Break the seal</button>}
        <button class="secondary" onClick={onClose}>Start week {state.week.number}</button>
      </div>
    </Sheet>
  );
}

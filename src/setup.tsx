import { useState } from "preact/hooks";
import { rpc, type Slot } from "./api";
import { ErrorNote, ResetPicker, useAction } from "./ui";

export function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const [mode, setMode] = useState<"" | "create" | "join">("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [players, setPlayers] = useState<Partial<Record<Slot, string>> | null>(null);
  const [reset, setReset] = useState({ dow: 0, time: "20:00" });
  const { busy, error, run, setError } = useAction();
  const back = () => { setMode(""); setPlayers(null); setError(""); };

  const create = () => run(async () => {
    await rpc("create_household", {
      p_name: name, p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      p_reset_dow: reset.dow, p_reset_time: reset.time,
    });
    await onDone();
  });
  const join = (seat: Slot | null) => run(async () => {
    await rpc("join_household", { p_code: code, p_name: name, p_seat: seat });
    await onDone();
  });

  const nameField = (
    <label>Your name
      <input value={name} maxLength={20} autocomplete="given-name" onInput={(e) => setName(e.currentTarget.value)} />
    </label>
  );

  return (
    <main class="setup">
      <img src="./img/trophy.jpg" alt="" class="hero-img" />
      <h1>Chore Duel</h1>
      {!mode && <>
        <p class="lead">Two players, one week of chores, one sealed prize.</p>
        <button class="primary" onClick={() => setMode("create")}>Start a household</button>
        <button class="secondary" onClick={() => setMode("join")}>Join with a code</button>
      </>}
      {mode === "create" && <form onSubmit={(e) => { e.preventDefault(); create(); }}>
        {nameField}
        <ResetPicker dow={reset.dow} time={reset.time} onChange={(dow, time) => setReset({ dow, time })} />
        <ErrorNote text={error} />
        <button class="primary" disabled={busy || !name.trim()}>{busy ? "Starting…" : "Start the duel"}</button>
        <button type="button" class="quiet" onClick={back}>Back</button>
      </form>}
      {mode === "join" && !players && <form onSubmit={(e) => {
        e.preventDefault();
        run(async () => setPlayers(await rpc("peek_household", { p_code: code })));
      }}>
        <label>Household code
          <input class="code" value={code} maxLength={9} autocapitalize="characters" autocomplete="off" placeholder="ABCD-2345"
            onInput={(e) => setCode(e.currentTarget.value.toUpperCase())} />
        </label>
        <p class="hint">It's in Settings on the other phone.</p>
        <ErrorNote text={error} />
        <button class="primary" disabled={busy || code.replace(/\W/g, "").length !== 8}>{busy ? "Checking…" : "Find household"}</button>
        <button type="button" class="quiet" onClick={back}>Back</button>
      </form>}
      {mode === "join" && players && <form onSubmit={(e) => { e.preventDefault(); join(null); }}>
        {!players.B && <>
          <p class="lead">{players.A} is waiting for an opponent.</p>
          {nameField}
          <button class="primary" disabled={busy || !name.trim()}>{busy ? "Joining…" : `Take on ${players.A}`}</button>
        </>}
        <ErrorNote text={error} />
        <p class="hint">Played before on another phone, or reinstalled? Pick up where you left off.</p>
        {(["A", "B"] as const).map((s) => players[s] &&
          <button type="button" class="secondary" disabled={busy} onClick={() => join(s)}>I'm {players[s]}</button>)}
        <button type="button" class="quiet" onClick={back}>Back</button>
      </form>}
    </main>
  );
}

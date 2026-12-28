import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** Runs an action once at a time and keeps its error for display. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError("");
    try { await action(); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}

export const ErrorNote = ({ text }: { text: string }) =>
  text ? <p class="error" role="alert">{text}</p> : null;

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} class="sheet" aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div class="sheet-body">
        <header class="row"><h2>{title}</h2><button class="quiet" onClick={onClose}>Close</button></header>
        {children}
      </div>
    </dialog>
  );
}

export function Points({ value, onChange, max = 100, label }:
  { value: number; onChange: (n: number) => void; max?: number; label: string }) {
  const set = (n: number) => onChange(Math.min(max, Math.max(1, n)));
  return (
    <div class="points">
      <button aria-label="Fewer points" onClick={() => set(value - 1)}>−</button>
      <input type="range" min={1} max={max} value={value} aria-label={label}
        onInput={(e) => set(Number(e.currentTarget.value))} />
      <button aria-label="More points" onClick={() => set(value + 1)}>+</button>
      <output>{value}</output>
    </div>
  );
}

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function ResetPicker({ dow, time, onChange }:
  { dow: number; time: string; onChange: (dow: number, time: string) => void }) {
  return (
    <div class="pair">
      <label>Crown the winner on
        <select value={dow} onChange={(e) => onChange(Number(e.currentTarget.value), time)}>
          {DAYS.map((d, i) => <option value={i}>{d}</option>)}
        </select>
      </label>
      <label>At
        <input type="time" value={time} onChange={(e) => e.currentTarget.value && onChange(dow, e.currentTarget.value)} />
      </label>
    </div>
  );
}

export function Confetti() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const c = ref.current!, g = c.getContext("2d")!;
    c.width = innerWidth; c.height = innerHeight;
    const colours = ["#ff7f63", "#42c4ba", "#ffc14d", "#fff4dc"];
    const bits = Array.from({ length: 120 }, (_, i) => ({
      x: Math.random() * c.width, y: -Math.random() * c.height * 0.8, s: 5 + Math.random() * 7,
      v: 2 + Math.random() * 3, a: Math.random() * 6, c: colours[i % 4],
    }));
    let frame = 0;
    const draw = () => {
      g.clearRect(0, 0, c.width, c.height);
      let alive = false;
      for (const b of bits) {
        b.y += b.v; b.a += 0.08; b.x += Math.sin(b.a);
        if (b.y < c.height) alive = true;
        g.save(); g.translate(b.x, b.y); g.rotate(b.a); g.fillStyle = b.c;
        g.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); g.restore();
      }
      if (alive) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={ref} class="confetti" aria-hidden="true" />;
}

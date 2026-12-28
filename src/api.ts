import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_KEY as string | undefined;
export const configured = Boolean(url && key);
export const serverUrl = url ?? "";
export const serverKey = key ?? "";

const db = createClient(url || "http://localhost", key || "none");

export type Slot = "A" | "B";
export const CATEGORIES = {
  CLEANING: ["Cleaning", "🧹"],
  KITCHEN: ["Kitchen", "🍳"],
  LAUNDRY: ["Laundry", "🧺"],
  PETS: ["Pets", "🐾"],
  YARD: ["Yard", "🌿"],
  MAINTENANCE: ["Projects", "🔧"],
  ERRANDS: ["Errands & admin", "🛍️"],
} as const;
export type Category = keyof typeof CATEGORIES;

export interface CustomCategory { id: string; name: string; emoji: string }

export interface Chore {
  id: string; slot: Slot; title: string; category: Category; custom: CustomCategory | null; minutes: number; points: number;
  ai_points: number | null; reason: string; challenge_points: number | null;
  challenge_state: "open" | "accepted" | "split" | null; created_at: string;
}
export interface Prize { id: string; text: string; slot: Slot }
export interface PastWeek {
  id: string; number: number; starts_at: string; closed_at: string; score_a: number; score_b: number;
  winner: Slot | "TIE"; prize: string | null; claimed: boolean;
  best: { title: string; points: number; slot: Slot };
}
export interface State {
  me: Slot;
  now: string;
  alert_token: string;
  household: { join_code: string; ha_token: string; tz: string; reset_dow: number; reset_time: string };
  names: { A: string; B?: string };
  week: { number: number; starts_at: string; ends_at: string; sealed: boolean };
  categories: CustomCategory[]; chores: Chore[]; prizes: Prize[]; history: PastWeek[];
}
export interface Draft {
  title: string; category: Category; custom_id?: string | null; minutes: number; points: number;
  reason?: string; aiPoints?: number; ai_index?: number;
}

const MESSAGES: Record<string, string> = {
  NOT_IN_HOUSEHOLD: "This phone isn't in a household any more. Join again with your code.",
  SERVER_FULL: "A household already exists here. Join it with the code from the other phone.",
  HOUSEHOLD_FULL: "This household already has two players.",
  BAD_CODE: "That code doesn't match a household. Check it and try again.",
  CHORE_LOCKED: "That chore can't be changed any more. Its week may have finished.",
  CHALLENGED: "This score has already been challenged once.",
  CHALLENGE_TOO_HIGH: "Suggest fewer points than the current score.",
  EMPTY_WEEK: "Nobody has logged anything this week, so there's nothing to win yet.",
  CATEGORY_EXISTS: "You already have a category with that name.",
  TOO_MANY_CATEGORIES: "You can have up to 20 of your own categories. Remove one first.",
  BAD_CATEGORY: "That category isn't available any more. Pick another one.",
  TOO_MANY_PRIZES: "The prize pool is full. Remove one first.",
  BAD_INPUT: "Describe your chores in 2 to 500 characters.",
  AI_LIMIT: "You've used today's AI scoring. You can still enter points yourself.",
  AI_NOT_SET_UP: "AI scoring isn't set up yet. You can still enter points yourself.",
  AI_KEY_REJECTED: "The AI key was rejected. You can still enter points yourself.",
  AI_BUSY: "The free AI is busy right now. Try again in a minute, or enter points yourself.",
  AI_FAILED: "The AI couldn't score that. Try again, or enter points yourself.",
  NO_CHORES: "The AI couldn't find anything to score in that. Reword it, or enter points yourself.",
};
const friendly = (raw: string) =>
  MESSAGES[raw] ?? "Couldn't reach the scoreboard. Check your connection and try again.";

export async function rpc<T = void>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(friendly(error.message));
  return data as T;
}

/** Every phone gets an anonymous account, so nobody has to sign in. */
export async function signIn() {
  const { data } = await db.auth.getSession();
  if (data.session) return;
  const { error } = await db.auth.signInAnonymously();
  if (error) throw new Error("Couldn't connect to the scoreboard. Check your connection and try again.");
}

export async function score(text: string): Promise<{ scoring_id: string; chores: Draft[] }> {
  const { data, error } = await db.functions.invoke("score", { body: { text } });
  if (!error) return data;
  const body = await (error.context as Response | undefined)?.json?.().catch(() => null);
  throw new Error(friendly(body?.error ?? "AI_FAILED"));
}

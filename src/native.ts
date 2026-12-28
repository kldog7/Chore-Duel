import { App } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Share } from "@capacitor/share";
import { serverKey, serverUrl, type State } from "./api";

export const isNative = Capacitor.isNativePlatform();

// Android's web view can report the page as hidden while the app is in front, so on a
// phone this goes by the app's own state instead.
let active = true;
if (isNative) App.addListener("appStateChange", (s) => { active = s.isActive; });
export const isActive = () => (isNative ? active : document.visibilityState === "visible");

export function onResume(run: () => void) {
  if (isNative) {
    const listener = App.addListener("appStateChange", (s) => { if (s.isActive) run(); });
    return () => { listener.then((l) => l.remove()); };
  }
  const listener = () => { if (isActive()) run(); };
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** The phone's back button closes a sheet or returns to the first tab before leaving the app. */
export function onBack(handle: () => boolean) {
  if (!isNative) return () => {};
  const listener = App.addListener("backButton", () => { if (!handle()) App.minimizeApp(); });
  return () => { listener.then((l) => l.remove()); };
}

export async function share(text: string) {
  try {
    if ((await Share.canShare()).value) await Share.share({ text });
    else await navigator.clipboard.writeText(text);
  } catch { /* closed the share sheet */ }
}

let scheduledFor = "";
export async function scheduleReminders(state: State) {
  if (!isNative || scheduledFor === state.week.ends_at) return;
  scheduledFor = state.week.ends_at;
  try {
    let { display } = await LocalNotifications.checkPermissions();
    if (display !== "granted" && display !== "denied") ({ display } = await LocalNotifications.requestPermissions());
    if (display !== "granted") return;
    const end = new Date(state.week.ends_at).getTime();
    const soon = end - 3 * 3600_000;
    await LocalNotifications.schedule({
      notifications: [
        { id: 1, title: "Three hours left", body: "Last chance to log chores before the crown is handed out.", at: soon },
        { id: 2, title: "The duel is over", body: "Open Chore Duel to see who won and break the seal.", at: end + 60_000 },
      ].filter((n) => n.at > Date.now())
        .map(({ at, ...n }) => ({ ...n, schedule: { at: new Date(at), allowWhileIdle: true } })),
    });
  } catch (e) { console.warn("Reminders unavailable", e); }
}

interface PartnerAlerts {
  show(options: { alerts: { id: string; title: string; body: string }[] }): Promise<void>;
  status(): Promise<{ allowed: boolean; checked: number }>;
  openSettings(): Promise<void>;
  configure(options: { url: string; key: string; token: string; seenUntil: string }): Promise<void>;
}
const PartnerAlerts = registerPlugin<PartnerAlerts>("PartnerAlerts");

/** Keeps the background check pointed at this player, and past anything already on screen. */
export async function syncPartnerAlerts(state: State) {
  if (!isNative) return;
  announce(state);
  try {
    await PartnerAlerts.configure({ url: serverUrl, key: serverKey, token: state.alert_token, seenUntil: state.now });
  } catch (e) { console.warn("Partner alerts unavailable", e); }
}

let last: { at: number; code: string; ids: Set<string> } | null = null;
/** While the app is open, reports a partner's chore as soon as it shows up. */
function announce(state: State) {
  const theirs = state.chores.filter((c) => c.slot !== state.me);
  // After a gap the chores are already on screen, so there's nothing to announce.
  if (last && last.code === state.household.join_code && Date.now() - last.at < 30_000) {
    const known = last.ids;
    const alerts = theirs.filter((c) => !known.has(c.id)).map((c) => ({
      id: c.id, title: `${state.names[c.slot]} logged a chore`, body: `${c.title}, ${c.points} ${c.points === 1 ? "point" : "points"}`,
    }));
    if (alerts.length) PartnerAlerts.show({ alerts }).catch((e) => console.warn("Alert failed", e));
  }
  last = { at: Date.now(), code: state.household.join_code, ids: new Set(theirs.map((c) => c.id)) };
}

export const alertStatus = () => PartnerAlerts.status();
export const testAlert = () => PartnerAlerts.show({
  alerts: [{ id: `test-${Date.now()}`, title: "Test alert", body: "Notifications work on this phone." }],
});
/** Asks for permission, or opens the phone's settings once Android won't show the question again. */
export async function allowAlerts() {
  const { display } = await LocalNotifications.requestPermissions();
  if (display !== "granted" || !(await alertStatus()).allowed) await PartnerAlerts.openSettings();
}

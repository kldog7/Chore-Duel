import { App } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Share } from "@capacitor/share";
import { serverKey, serverUrl, type State } from "./api";

export const isNative = Capacitor.isNativePlatform();

export function onResume(run: () => void) {
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && run());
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
    if (display === "prompt") ({ display } = await LocalNotifications.requestPermissions());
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
  configure(options: { url: string; key: string; token: string; seenUntil: string }): Promise<void>;
}
const PartnerAlerts = registerPlugin<PartnerAlerts>("PartnerAlerts");

/** Keeps the background check pointed at this player, and past anything already on screen. */
export async function syncPartnerAlerts(state: State) {
  if (!isNative) return;
  try {
    await PartnerAlerts.configure({ url: serverUrl, key: serverKey, token: state.alert_token, seenUntil: state.now });
  } catch (e) { console.warn("Partner alerts unavailable", e); }
}

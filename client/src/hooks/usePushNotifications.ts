import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { registerPushToken } from "../lib/api";

export function usePushNotifications({
  enabled,
}: {
  enabled: boolean;
}) {
  useEffect(() => {
    if (!enabled || !Capacitor.isNativePlatform()) return;

    const platform = Capacitor.getPlatform();
    if (platform !== "android" && platform !== "ios") return;

    let cancelled = false;
    const handles: Array<{ remove: () => Promise<void> }> = [];

    const setup = async () => {
      try {
        if (platform === "android") {
          await PushNotifications.createChannel({
            id: "breev_calls",
            name: "Incoming Calls",
            description: "High-priority alerts for incoming Breev voice and video calls",
            importance: 5,
            visibility: 1,
            vibration: true,
          });
          await PushNotifications.createChannel({
            id: "breev_messages",
            name: "Messages",
            description: "New Breev message alerts",
            importance: 4,
            visibility: 1,
            vibration: true,
          });
        }

        const current = await PushNotifications.checkPermissions();
        let granted = current.receive === "granted";
        if (!granted && current.receive !== "denied") {
          const requested = await PushNotifications.requestPermissions();
          granted = requested.receive === "granted";
        }
        if (!granted || cancelled) return;

        handles.push(
          await PushNotifications.addListener("registration", (token) => {
            if (!cancelled && token.value) {
              void registerPushToken(token.value, platform).catch(() => undefined);
            }
          })
        );

        handles.push(
          await PushNotifications.addListener("registrationError", () => {
            // Silently ignore push registration errors on unsupported devices
          })
        );

        handles.push(
          await PushNotifications.addListener("pushNotificationActionPerformed", () => {
            // Opening the app reconnects Socket.IO, which delivers the pending call_offer.
          })
        );

        await PushNotifications.register();
      } catch {
        // Ignore on devices without Google Play Services
      }
    };

    void setup();

    return () => {
      cancelled = true;
      for (const h of handles) {
        void h.remove().catch(() => undefined);
      }
    };
  }, [enabled]);
}

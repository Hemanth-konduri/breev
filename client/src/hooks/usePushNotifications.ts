import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { apiFetch, registerPushToken, unregisterPushToken } from "../lib/api";

let deviceToken = "";
let registration = "Waiting for Firebase registration. Reopen Breev and try again.";

export async function clearDevicePush(){
  const token=deviceToken;
  deviceToken="";
  if(token) await unregisterPushToken(token).catch(()=>undefined);
}

export async function testPush(){
  if(Capacitor.getPlatform()!=="android")return "Open Breev on Android to test this phone.";
  if((await PushNotifications.checkPermissions()).receive!=="granted")return "Allow notifications in Android settings for Breev.";
  const channels=await PushNotifications.listChannels().catch(()=>null);
  const blocked=channels?.channels.filter(c=>Number(c.importance)===0).map(c=>c.name);
  if(blocked?.length)return "Enable these Android notification channels: "+blocked.join(", ");
  if(!deviceToken) return registration;
  await registerPushToken(deviceToken,"android");
  return (await apiFetch<{result:string}>("/api/push/test",{method:"POST",body:JSON.stringify({token:deviceToken})})).result;
}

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
              deviceToken=token.value;
              const save=async()=>{
                for(const delay of [0,3000,10000]){
                  if(delay) await new Promise(resolve=>setTimeout(resolve,delay));
                  if(cancelled || deviceToken!==token.value)return;
                  try {await registerPushToken(token.value,platform);return;} catch {registration="Unable to register this phone with Breev.";}
                }
              };
              void save();
            }
          })
        );

        handles.push(
          await PushNotifications.addListener("registrationError", () => {
            registration="Firebase registration failed. Check Google Play services.";
          })
        );

        handles.push(
          await PushNotifications.addListener("pushNotificationActionPerformed", () => {
            // Opening the app reconnects Socket.IO, which delivers the pending call_offer.
          })
        );

        await PushNotifications.register();
      } catch {
        registration="Android notification setup failed.";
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

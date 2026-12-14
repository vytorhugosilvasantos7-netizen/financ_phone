import { exportApplicationServerKey, exportVapidKeys, generateVapidKeys } from "@negrel/webpush";

const keys = await generateVapidKeys({ extractable: true });
const secret = crypto.getRandomValues(new Uint8Array(32));
console.log("Chave pública para config.js:", await exportApplicationServerKey(keys));
console.log("MOBILE_VAPID_KEYS (segredo):", JSON.stringify(await exportVapidKeys(keys)));
console.log("MOBILE_CRON_SECRET (segredo):", Array.from(secret, (byte) => byte.toString(16).padStart(2, "0")).join(""));

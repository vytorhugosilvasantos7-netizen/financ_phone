import { ApplicationServer, importVapidKeys, PushMessageError, Urgency } from "@negrel/webpush";

type Job = {
  job_id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  title: string;
  body: string;
};

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Variável ${name} não configurada.`);
  return value;
}

const projectUrl = required("SUPABASE_URL").replace(/\/$/, "");
const serviceKey = required("SUPABASE_SERVICE_ROLE_KEY");
const cronSecret = required("MOBILE_CRON_SECRET");
const vapidKeys = await importVapidKeys(JSON.parse(required("MOBILE_VAPID_KEYS")));
const pushServer = await ApplicationServer.new({
  contactInformation: required("MOBILE_VAPID_CONTACT"),
  vapidKeys,
});

function matchesSecret(value: string | null): boolean {
  if (!value || value.length !== cronSecret.length) return false;
  let different = 0;
  for (let i = 0; i < value.length; i++) different |= value.charCodeAt(i) ^ cronSecret.charCodeAt(i);
  return different === 0;
}

async function rpc(name: string, body: object): Promise<unknown> {
  const response = await fetch(`${projectUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Falha na operação ${name}: HTTP ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method !== "POST") return new Response("Método não permitido", { status: 405 });
  if (!matchesSecret(request.headers.get("x-mobile-cron-secret"))) return new Response("Não autorizado", { status: 401 });
  try {
    const jobs = await rpc("claim_mobile_push_jobs", {});
    if (!Array.isArray(jobs)) throw new Error("A fila retornou um formato inválido.");
    let failed = false;
    for (const job of jobs as Job[]) {
      let result = "sent";
      try {
        const url = new URL(job.endpoint);
        if (url.protocol !== "https:" || !url.hostname.endsWith(".push.apple.com") || url.port || url.username || url.password) {
          throw new Error("Destino de notificação não permitido.");
        }
        await pushServer.subscribe({ endpoint: job.endpoint, keys: job.keys }).pushTextMessage(
          JSON.stringify({ title: job.title, body: job.body }),
          { ttl: 86400, urgency: Urgency.Normal },
        );
      } catch (error) {
        result = error instanceof PushMessageError && error.isGone() ? "gone" : "retry";
        if (result === "retry") failed = true;
        console.error("Falha ao enviar notificação; a entrega será repetida ou removida.", result);
      }
      await rpc("finish_mobile_push_job", { p_id: job.job_id, p_result: result });
    }
    return new Response(JSON.stringify({ processed: jobs.length, retry: failed }), {
      status: failed ? 503 : 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Falha ao processar a fila de notificações.", error instanceof Error ? error.message : String(error));
    return new Response("Erro ao processar notificações.", { status: 500 });
  }
});

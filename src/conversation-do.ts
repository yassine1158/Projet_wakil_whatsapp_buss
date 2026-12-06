import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";
import type { Effort } from "./agent";
import { defaultBrain, predict } from "./brain";
import { DEFAULT_FREE_MODEL, withFreeFallback, workersAiClient } from "./free-model";
import { loadCatalog } from "./catalog";
import {
  addIncoming,
  appendLog,
  enqueueMessage,
  pauseAssistant,
  processPending,
  recordOwnerReply,
  resumeAssistant,
  type EngineDeps,
  type InboxReporter,
} from "./engine";
import { conversationKey, INBOX_NAME } from "./names";
import { tenantById, whatsappFor } from "./registry";
import { workersAiTranscriber } from "./transcribe";
import type { ConversationMeta, Env, IncomingMessage, LogEntry, Tenant } from "./types";
import { voiceBridge } from "./call/bridge";
import { whatsappVoice } from "./voice";
import { WhatsAppError } from "./whatsapp";

export type WebReply =
  | { type: "text"; text: string }
  | { type: "image"; url: string; caption?: string }
  | { type: "link"; label: string; url: string };

export interface Transcript {
  meta: ConversationMeta | null;
  log: LogEntry[];
  handoffUntil: number;
}

/** Messages par jour et par visiteur du chat web, pour borner le coût d'un abus. */
const WEB_DAILY_LIMIT = 60;
/** Une conversation web sans activité pendant 30 jours est effacée. */
const WEB_TTL_MS = 30 * 24 * 3_600_000;
/** Code Meta : le client n'a pas écrit depuis plus de 24 h. */
const WINDOW_CLOSED = 131047;

export const WEB_LIMIT_REPLY =
  "Vous avez atteint la limite de messages pour aujourd'hui. Pour continuer, contactez-nous par téléphone ou sur WhatsApp.";

/**
 * Une conversation = un client chez une entreprise (un numéro WhatsApp, ou une session
 * du chat web). Le Durable Object garantit que ses messages sont traités dans l'ordre.
 */
export class ConversationDO extends DurableObject<Env> {
  async enqueue(tenantId: string, phoneNumberId: string, message: IncomingMessage): Promise<boolean> {
    const debounce = Number(this.env.DEBOUNCE_MS ?? 4000);
    return enqueueMessage(this.ctx.storage, tenantId, phoneNumberId, message, Date.now(), debounce);
  }

  /** Chat du site web (ou essai depuis l'application) : traite le message et renvoie les réponses. */
  async chat(tenantId: string, sessionId: string, text: string, options: { test?: boolean } = {}): Promise<WebReply[]> {
    const tenant = await tenantById(this.env, tenantId);
    if (!tenant) return [];
    const storage = this.ctx.storage;
    const now = Date.now();

    const day = new Date(now).toISOString().slice(0, 10);
    const quota = await storage.get<{ day: string; count: number }>("webQuota");
    const count = quota?.day === day ? quota.count : 0;
    if (count >= WEB_DAILY_LIMIT) return [{ type: "text", text: WEB_LIMIT_REPLY }];
    await storage.put("webQuota", { day, count: count + 1 });

    const meta: ConversationMeta = {
      channel: "web",
      tenantId,
      phoneNumberId: tenant.whatsapp?.phoneNumberId ?? "",
      customerId: sessionId,
      test: options.test,
    };
    const message: IncomingMessage = {
      id: crypto.randomUUID(),
      from: sessionId,
      timestamp: now,
      kind: "text",
      text,
      rawType: "text",
    };
    await addIncoming(storage, meta, message);

    const replies: WebReply[] = [];
    await processPending({
      ...(await this.engineDeps(tenant)),
      sink: {
        sendText: async (t) => void replies.push({ type: "text", text: t }),
        sendImage: async (url, caption) => void replies.push({ type: "image", url, caption }),
        sendLink: async (label, url) => void replies.push({ type: "link", label, url }),
      },
    });
    await storage.setAlarm(now + WEB_TTL_MS);
    return replies;
  }

  /**
   * Appel WhatsApp : une phrase dite par le client, transcrite. Même conversation que son fil
   * WhatsApp (historique, commandes, numéro connu) ; les réponses reviennent pour être dites à voix
   * haute, et une photo demandée part dans le fil WhatsApp.
   */
  async voice(tenantId: string, phoneNumberId: string, customer: string, text: string): Promise<WebReply[]> {
    const tenant = await tenantById(this.env, tenantId);
    if (!tenant) return [];
    const now = Date.now();
    const meta: ConversationMeta = { channel: "whatsapp", tenantId, phoneNumberId, customerId: customer, customerPhone: customer };
    const message: IncomingMessage = { id: crypto.randomUUID(), from: customer, timestamp: now, kind: "text", text, rawType: "call" };
    await addIncoming(this.ctx.storage, meta, message);

    const replies: WebReply[] = [];
    const deps = await this.engineDeps(tenant);
    await processPending({
      ...deps,
      sink: {
        sendText: async (t) => void replies.push({ type: "text", text: t }),
        sendImage: (url, caption) => deps.whatsapp.sendImage(customer, url, caption),
      },
    });
    return replies;
  }

  /** Fil de la conversation, pour l'application. */
  async transcript(): Promise<Transcript> {
    const storage = this.ctx.storage;
    return {
      meta: (await storage.get<ConversationMeta>("meta")) ?? null,
      log: (await storage.get<LogEntry[]>("log")) ?? [],
      handoffUntil: (await storage.get<number>("handoffUntil")) ?? 0,
    };
  }

  /**
   * Réponse écrite par l'équipe depuis l'application. Elle part sur WhatsApp, et
   * l'assistant se met en retrait pour laisser l'équipe continuer.
   */
  async teamReply(text: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const storage = this.ctx.storage;
    const meta = await storage.get<ConversationMeta>("meta");
    const tenant = meta && (await tenantById(this.env, meta.tenantId));
    if (!meta || !tenant) return { ok: false, error: "not_found" };
    if (meta.channel !== "whatsapp") return { ok: false, error: "web_channel" };
    try {
      await (await whatsappFor(this.env, tenant)).sendText(meta.customerId, text);
    } catch (err) {
      const closed = err instanceof WhatsAppError && err.code === WINDOW_CLOSED;
      return { ok: false, error: closed ? "window_closed" : "send_failed" };
    }
    const now = Date.now();
    // Gardé dans l'historique pour que l'assistant sache ce que l'équipe a répondu.
    const history = (await storage.get<Anthropic.Beta.BetaMessageParam[]>("history")) ?? [];
    if (history.length) {
      await storage.put("history", [
        ...history,
        { role: "assistant", content: [{ type: "text", text: `[Message de l'équipe] ${text}` }] },
      ]);
    }
    await appendLog(storage, [{ from: "equipe", text, at: now }]);
    await pauseAssistant(storage, now + (tenant.handoffHours ?? 12) * 3_600_000);
    await this.reporter(tenant).conversation({ meta, lastText: text, lastFrom: "equipe", at: now, status: "equipe" });
    return { ok: true };
  }

  /** Réponse envoyée par le patron depuis son application WhatsApp Business (numéro en coexistence). */
  async ownerEcho(tenantId: string, phoneNumberId: string, customer: string, echo: { id: string; text: string; at: number }): Promise<void> {
    const tenant = await tenantById(this.env, tenantId);
    if (!tenant) return;
    const meta: ConversationMeta = { channel: "whatsapp", tenantId, phoneNumberId, customerId: customer, customerPhone: customer };
    const saved = await recordOwnerReply(this.ctx.storage, meta, echo, Date.now() + (tenant.handoffHours ?? 12) * 3_600_000);
    if (saved) await this.reporter(tenant).conversation({ meta: saved, lastText: echo.text, lastFrom: "equipe", at: echo.at, status: "equipe" });
  }

  async pause(hours: number): Promise<void> {
    await pauseAssistant(this.ctx.storage, Date.now() + hours * 3_600_000);
    await this.reportStatus("equipe");
  }

  async resume(): Promise<void> {
    await resumeAssistant(this.ctx.storage);
    await this.reportStatus("wakil");
  }

  async alarm(): Promise<void> {
    const meta = await this.ctx.storage.get<ConversationMeta>("meta");
    // Sur le web, l'alarme ne sert qu'à effacer une conversation abandonnée.
    if (meta?.channel === "web") {
      await this.ctx.storage.deleteAll();
      return;
    }
    const tenant = meta && (await tenantById(this.env, meta.tenantId));
    if (!tenant) return;
    try {
      await processPending(await this.engineDeps(tenant));
    } catch (err) {
      // Ne pas relancer l'alarme : une nouvelle tentative renverrait des messages en double.
      console.error("Traitement de la conversation échoué", err);
    }
  }

  private async reportStatus(status: "wakil" | "equipe") {
    const meta = await this.ctx.storage.get<ConversationMeta>("meta");
    if (!meta) return;
    await this.inbox().setConversationStatus(conversationKey(meta), status);
  }

  private inbox() {
    return this.env.INBOX.get(this.env.INBOX.idFromName(INBOX_NAME));
  }

  private reporter(tenant: Tenant): InboxReporter {
    return {
      conversation: async ({ meta, lastText, lastFrom, at, status, responseMs, handoff }) => {
        await this.inbox().touchConversation({
          key: conversationKey(meta),
          tenant: tenant.id,
          channel: meta.channel,
          customerId: meta.customerId,
          name: meta.customerName ?? null,
          phone: meta.customerPhone ?? null,
          lastText,
          lastFrom,
          lastAt: at,
          status,
          test: !!meta.test,
        }, { responseMs, handoff });
      },
      order: async (order) => {
        const meta = await this.ctx.storage.get<ConversationMeta>("meta");
        await this.inbox().addOrder({
          ...order,
          tenant: tenant.id,
          conversationKey: meta ? conversationKey(meta) : "",
          status: "nouvelle",
        });
      },
      brainSample: async (sample) => {
        await this.inbox().addBrainSample({ ...sample, tenant: tenant.id });
      },
    };
  }

  private async engineDeps(tenant: Tenant): Promise<EngineDeps> {
    return {
      storage: this.ctx.storage,
      tenant,
      whatsapp: await whatsappFor(this.env, tenant),
      claude: withFreeFallback(
        this.env.ANTHROPIC_API_KEY
          ? new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, baseURL: this.env.ANTHROPIC_BASE_URL || undefined })
          : null,
        workersAiClient((model, input) => this.env.AI.run(model as never, input as never), this.env.FREE_MODEL || DEFAULT_FREE_MODEL),
      ),
      agentConfig: {
        model: this.env.CLAUDE_MODEL ?? "claude-opus-5-5",
        effort: (this.env.CLAUDE_EFFORT ?? "low") as Effort,
      },
      transcribe: workersAiTranscriber(this.env.AI),
      speak: whatsappVoice(voiceBridge(this.env)),
      loadCatalog: () => loadCatalog(tenant),
      now: Date.now,
      inbox: this.reporter(tenant),
      brain: (context, text) => predict(defaultBrain(), context, text),
    };
  }
}

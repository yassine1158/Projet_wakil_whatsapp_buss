import type Anthropic from "@anthropic-ai/sdk";
import { runAgent, type AgentConfig, type ClaudeClient } from "./agent";
import { anonymize, claudeAction, type BrainPrediction } from "./brain";
import { sanitizeHistory, trimHistory } from "./history";
import { buildSystemPrompt, buildTurnContext } from "./prompt";
import { isServing } from "./subscription";
import type { ToolContext } from "./tools";
import type { Transcriber } from "./transcribe";
import type { Catalog, ConversationMeta, IncomingMessage, LogEntry, Order, Tenant } from "./types";
import { bytesToBase64 } from "./encoding";

type MessageParam = Anthropic.Beta.BetaMessageParam;
type BlockParam = Anthropic.Beta.BetaContentBlockParam;

/** Sous-ensemble du stockage d'un Durable Object utilisé ici (remplaçable en test). */
export interface ConversationStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
}

export interface WhatsAppSender {
  sendText(to: string, body: string): Promise<void>;
  sendImage(to: string, link: string, caption?: string): Promise<void>;
  sendTemplate(to: string, name: string, language: string, bodyParams: string[]): Promise<void>;
  sendAudio(to: string, audio: Uint8Array, mimeType: string): Promise<void>;
  markReadWithTyping(messageId: string): Promise<void>;
  downloadMedia(mediaId: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
}

/** Où partent les réponses destinées au client : WhatsApp, ou la réponse HTTP du chat web. */
export interface ReplySink {
  sendText(text: string): Promise<void>;
  sendImage(link: string, caption?: string): Promise<void>;
  /** Chat web seulement : bouton qui ouvre WhatsApp, affiché sous les réponses. */
  sendLink?(label: string, url: string): Promise<void>;
  /** WhatsApp seulement : la réponse dite à voix haute. */
  sendAudio?(audio: Uint8Array, mimeType: string): Promise<void>;
}

/** Synthèse vocale d'une réponse écrite, ou null si elle échoue. */
export type VoiceMaker = (text: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;

const MAX_SEEN = 100;
const MAX_LOG = 200;
const MAX_ORDERS = 50;
/** Délai maximal d'attente avant de répondre quand le client enchaîne les messages. */
const MAX_WAIT_MS = 15_000;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export const TECHNICAL_ISSUE_REPLY =
  "Désolé, j'ai un petit souci technique. Un conseiller de l'équipe va vous recontacter très vite.";
export const WEB_HANDOFF_REPLY = "Votre message a bien été transmis à un conseiller, qui va vous recontacter.";
export const TRIAL_ENDED_NOTICE =
  "⏳ Votre essai Wakil est terminé : vos clients ne reçoivent plus de réponse automatique, leurs messages vous sont transférés ici. Pour réactiver Wakil, répondez à l'équipe Wakil ou ouvrez votre espace.";

/**
 * Ajoute un message à la file d'attente de la conversation.
 * Renvoie false pour un doublon (Meta renvoie parfois la même notification).
 */
export async function addIncoming(
  storage: ConversationStorage,
  meta: ConversationMeta,
  message: IncomingMessage,
): Promise<boolean> {
  const seen = (await storage.get<string[]>("seen")) ?? [];
  if (seen.includes(message.id)) return false;
  await storage.put("seen", [...seen, message.id].slice(-MAX_SEEN));

  const saved = (await storage.get<ConversationMeta>("meta")) ?? meta;
  if (message.name) saved.customerName = message.name;
  await storage.put("meta", saved);

  const pending = (await storage.get<IncomingMessage[]>("pending")) ?? [];
  pending.push(message);
  await storage.put("pending", pending);
  return true;
}

/**
 * Met un message WhatsApp en file d'attente. La réponse part après `debounceMs` sans
 * nouveau message (au plus MAX_WAIT_MS après le premier), pour répondre une seule fois
 * à un client qui envoie plusieurs messages d'affilée.
 */
export async function enqueueMessage(
  storage: ConversationStorage,
  tenantId: string,
  phoneNumberId: string,
  message: IncomingMessage,
  now: number,
  debounceMs: number,
): Promise<boolean> {
  const meta: ConversationMeta = {
    channel: "whatsapp",
    tenantId,
    phoneNumberId,
    customerId: message.from,
    customerPhone: message.from,
  };
  if (!(await addIncoming(storage, meta, message))) return false;
  let firstAt = await storage.get<number>("firstPendingAt");
  if (firstAt === undefined) {
    firstAt = now;
    await storage.put("firstPendingAt", firstAt);
  }
  await storage.setAlarm(Math.min(now + debounceMs, firstAt + MAX_WAIT_MS));
  return true;
}

/** Ajoute des lignes au fil de conversation lu par l'application. */
export async function appendLog(storage: ConversationStorage, entries: LogEntry[]) {
  if (!entries.length) return;
  const log = (await storage.get<LogEntry[]>("log")) ?? [];
  await storage.put("log", [...log, ...entries].slice(-MAX_LOG));
}

/** Ce que le moteur signale à la boîte de réception de l'application. */
export interface InboxReporter {
  conversation(update: {
    meta: ConversationMeta;
    lastText: string;
    lastFrom: LogEntry["from"];
    at: number;
    status: "wakil" | "equipe";
    /** Pour la page Résultats : du premier message du client à la première réponse partie (vraie réponse de Wakil). */
    responseMs?: number;
    /** Pour la page Résultats : Wakil vient de passer la main à un conseiller. */
    handoff?: boolean;
  }): Promise<void>;
  order(order: Order): Promise<void>;
  /** Mode ombre de Wakil Brain : sa prédiction et ce que Claude a fait. */
  brainSample?(sample: BrainSample): Promise<void>;
}

export interface BrainSample {
  at: number;
  /** Dernier message de l'assistant avant celui du client (sans numéros ni e-mails). */
  context: string;
  /** Message du client (sans numéros ni e-mails). */
  text: string;
  predicted: string;
  confidence: number;
  /** Ce que Claude a fait : reponse, humain, commande ou photo. */
  teacher: string;
}

export async function pauseAssistant(storage: ConversationStorage, until: number) {
  await storage.put("handoffUntil", until);
}

/**
 * Le patron a répondu lui-même depuis l'application WhatsApp Business (numéro en coexistence) :
 * sa réponse rejoint le fil et l'historique, et l'assistant se met en retrait pour ce client,
 * comme quand l'équipe répond depuis l'application Wakil.
 */
export async function recordOwnerReply(
  storage: ConversationStorage,
  meta: ConversationMeta,
  echo: { id: string; text: string; at: number },
  pauseUntil: number,
): Promise<ConversationMeta | null> {
  // Meta renvoie parfois la même notification.
  const seen = (await storage.get<string[]>("seen")) ?? [];
  if (seen.includes(echo.id)) return null;
  await storage.put("seen", [...seen, echo.id].slice(-MAX_SEEN));
  const { text, at } = echo;
  const saved = (await storage.get<ConversationMeta>("meta")) ?? meta;
  await storage.put("meta", saved);
  const history = (await storage.get<MessageParam[]>("history")) ?? [];
  if (history.length) {
    await storage.put("history", [...history, { role: "assistant", content: [{ type: "text", text: `[Message de l'équipe] ${text}` }] }]);
  }
  await appendLog(storage, [{ from: "equipe", text, at }]);
  await pauseAssistant(storage, Math.max(pauseUntil, (await storage.get<number>("handoffUntil")) ?? 0));
  return saved;
}

export async function resumeAssistant(storage: ConversationStorage) {
  await storage.delete("handoffUntil");
}

export interface EngineDeps {
  storage: ConversationStorage;
  tenant: Tenant;
  /** Sert aux notifications du patron, et sur WhatsApp aux réponses et aux médias. */
  whatsapp: WhatsAppSender;
  /** Destination des réponses ; par défaut, le WhatsApp du client. */
  sink?: ReplySink;
  claude: ClaudeClient;
  agentConfig: AgentConfig;
  transcribe: Transcriber;
  /** Réponses vocales sur WhatsApp (voir Tenant.voiceReplies) ; sans elle, Wakil n'écrit que du texte. */
  speak?: VoiceMaker;
  loadCatalog: () => Promise<Catalog>;
  now: () => number;
  inbox?: InboxReporter;
  /** Wakil Brain, en mode ombre : ne change jamais la réponse envoyée. */
  brain?: (context: string, text: string) => BrainPrediction;
  log?: (message: string, err?: unknown) => void;
}

/** Traite les messages en attente : comprend, répond, enregistre. */
export async function processPending(deps: EngineDeps): Promise<void> {
  const { storage, tenant, whatsapp } = deps;
  const log = deps.log ?? ((m, e) => console.error(m, e ?? ""));

  const pending = (await storage.get<IncomingMessage[]>("pending")) ?? [];
  const meta = await storage.get<ConversationMeta>("meta");
  await storage.delete("pending");
  await storage.delete("firstPendingAt");
  if (!pending.length || !meta) return;

  const isWeb = meta.channel === "web";
  // Phrases dites pendant un appel WhatsApp : la réponse est attendue à voix haute, tout de suite.
  const inCall = pending.every((m) => m.rawType === "call");
  const sink: ReplySink = deps.sink ?? {
    sendText: (text) => whatsapp.sendText(meta.customerId, text),
    sendImage: (link, caption) => whatsapp.sendImage(meta.customerId, link, caption),
    sendAudio: (audio, mimeType) => whatsapp.sendAudio(meta.customerId, audio, mimeType),
  };
  const now = deps.now();
  const sent: LogEntry[] = [];
  // Pour la page Résultats : quand la première réponse est partie, si Wakil a vraiment répondu, s'il a passé la main.
  let firstReplyAt: number | undefined;
  let answered = false;
  let handedOff = false;
  const reply = (text: string) => {
    sent.push({ from: "wakil", text, at: now });
    return sink.sendText(text).then(
      () => void (firstReplyAt ??= deps.now()),
      (e) => log("Envoi au client échoué", e),
    );
  };
  const history = (await storage.get<MessageParam[]>("history")) ?? [];
  const notifyOwner = (text: string) =>
    meta.test ? Promise.resolve() : sendToOwner(deps, text).catch((e) => log("Notification patron échouée", e));

  let catalog: Catalog | undefined;
  try {
    catalog = await deps.loadCatalog();
  } catch (err) {
    log("Chargement du catalogue échoué", err);
  }
  const hint = catalog ? catalog.products.map((p) => p.name).join(", ") : "";
  const blocks: BlockParam[] = [];
  const received: LogEntry[] = [];
  for (const m of pending) {
    // Ce qui a échoué (vocal, photo) est noté dans le fil de l'application, pas envoyé au modèle.
    const problems: string[] = [];
    const note = (message: string, err?: unknown) => {
      log(message, err);
      problems.push(err === undefined ? message : `${message} : ${errorText(err)}`);
    };
    const converted = await toContentBlocks(m, whatsapp, deps.transcribe, hint, note);
    blocks.push(...converted);
    const text = blocksToText(converted) || `[${m.rawType}]`;
    received.push({ from: "client", text: problems.length ? `${text}\n⚠️ ${problems.join(" · ")}` : text, at: m.timestamp || now });
  }

  // À chaque sortie : fil de conversation à jour et résumé envoyé à l'application.
  const finish = async () => {
    await appendLog(storage, [...received, ...sent]);
    if (!deps.inbox) return;
    const last = sent.at(-1) ?? received.at(-1)!;
    const paused = now < ((await storage.get<number>("handoffUntil")) ?? 0);
    // Une phrase d'appel n'est pas un message : son délai (une seconde ou deux) fausserait celui des messages.
    const waitedSince = Math.min(...received.map((r) => r.at));
    const responseMs = answered && !inCall && firstReplyAt !== undefined ? Math.max(0, firstReplyAt - waitedSince) : undefined;
    await deps.inbox
      .conversation({
        meta, lastText: last.text, lastFrom: last.from, at: now, status: paused ? "equipe" : "wakil",
        ...(responseMs !== undefined && { responseMs }),
        ...(handedOff && { handoff: true }),
      })
      .catch((e) => log("Mise à jour de la boîte de réception échouée", e));
  };

  // Essai ou abonnement terminé : comme pour un conseiller, l'assistant se tait et fait suivre au patron.
  // Le mode essai de l'application reste ouvert, pour que le patron voie ce qu'il réactive.
  if (!meta.test && !isServing(tenant, now)) {
    await notifyOwner(`${TRIAL_ENDED_NOTICE}\n\n💬 Message de ${who(meta)} :\n${blocksToText(blocks)}${contactLine(meta)}`);
    if (isWeb || inCall) await reply(WEB_HANDOFF_REPLY);
    await saveHistory(storage, [...history, { role: "user", content: blocks }]);
    await finish();
    return;
  }

  // Conversation confiée à un conseiller : l'assistant se tait et fait suivre au patron.
  const handoffUntil = (await storage.get<number>("handoffUntil")) ?? 0;
  if (now < handoffUntil) {
    // En coexistence, le patron voit déjà le message dans son application WhatsApp Business.
    if (!(meta.channel === "whatsapp" && tenant.whatsapp?.coexistence)) await notifyOwner(`💬 Nouveau message de ${who(meta)} (conversation suivie par un conseiller) :\n${blocksToText(blocks)}${contactLine(meta)}`);
    if (isWeb || inCall) await reply(WEB_HANDOFF_REPLY);
    await saveHistory(storage, [...history, { role: "user", content: blocks }]);
    await finish();
    return;
  }

  if (!isWeb) {
    // Une phrase dite pendant un appel n'est pas un message WhatsApp : rien à marquer comme lu.
    const lastMessage = [...pending].reverse().find((m) => m.rawType !== "call");
    if (lastMessage) await whatsapp.markReadWithTyping(lastMessage.id).catch((e) => log("Accusé de lecture échoué", e));
  }

  if (!catalog) {
    await reply(TECHNICAL_ISSUE_REPLY);
    await notifyOwner(`⚠️ Wakil n'a pas pu charger le catalogue. Message de ${who(meta)} :\n${blocksToText(blocks)}${contactLine(meta)}`);
    await saveHistory(storage, [...history, { role: "user", content: blocks }]);
    await finish();
    return;
  }

  const userContent: BlockParam[] = [{ type: "text", text: buildTurnContext(tenant, meta, now) }, ...blocks];

  // Sur WhatsApp, le numéro du client est celui qui écrit : il ne change pas.
  const rememberPhone = async (raw: string | undefined) => {
    if (meta.channel === "whatsapp") return meta.customerPhone;
    const phone = normalizePhone(raw, tenant.defaultCountryCode);
    if (phone && phone !== meta.customerPhone) {
      meta.customerPhone = phone;
      await storage.put("meta", meta);
    }
    return meta.customerPhone;
  };

  // Chat web : après une commande ou une demande de conseiller, le visiteur peut aussi l'envoyer
  // sur le WhatsApp de l'entreprise. L'équipe la reçoit même si ses notifications ne sont pas encore reliées.
  const links: { label: string; url: string }[] = [];
  const businessWa = isWeb && sink.sendLink ? businessWhatsApp(tenant, catalog) : undefined;

  const toolContext: ToolContext = {
    catalog,
    sendImage: (link, caption) => {
      sent.push({ from: "wakil", text: `[Photo] ${caption ?? ""}`.trim(), at: now });
      return sink.sendImage(link, caption);
    },
    saveOrder: async (data, phone) => {
      const customerPhone = await rememberPhone(phone);
      if (!customerPhone) return null;
      const order: Order = {
        ...data,
        reference: `W-${now.toString(36).toUpperCase().slice(-6)}`,
        createdAt: now,
        channel: meta.channel,
        customerPhone,
      };
      const orders = (await storage.get<Order[]>("orders")) ?? [];
      await storage.put("orders", [...orders, order].slice(-MAX_ORDERS));
      await notifyOwner(formatOrderForOwner(order));
      if (!meta.test) await deps.inbox?.order(order).catch((e) => log("Commande non transmise à l'application", e));
      if (businessWa) links.push({ label: "Envoyer aussi ma demande sur WhatsApp", url: waLink(businessWa, formatOrderForCustomer(tenant, order)) });
      return order;
    },
    requestHuman: async (reason, summary, phone) => {
      const customerPhone = await rememberPhone(phone);
      if (!customerPhone) return false;
      await pauseAssistant(storage, now + (tenant.handoffHours ?? 12) * 3_600_000);
      const resume = isWeb ? "" : `\nPour réactiver l'assistant : #reprendre ${meta.customerId}`;
      await notifyOwner(
        `🙋 Un client demande un conseiller\nClient : ${who(meta)}${isWeb ? " · via le site web" : ""}\nMotif : ${reason}\nRésumé : ${summary}${contactLine(meta)}${resume}`,
      );
      if (businessWa) links.push({ label: "Écrire à l'équipe sur WhatsApp", url: waLink(businessWa, `Bonjour ${tenant.businessName}, je viens de votre site web : ${summary}`) });
      handedOff = true;
      return true;
    },
  };

  let result;
  try {
    result = await runAgent(
      deps.claude,
      deps.agentConfig,
      buildSystemPrompt(tenant, catalog, meta.channel),
      history,
      userContent,
      toolContext,
    );
  } catch (err) {
    log("Appel à Claude échoué", err);
    await reply(TECHNICAL_ISSUE_REPLY);
    await notifyOwner(`⚠️ Wakil n'a pas pu répondre à ${who(meta)} :\n${blocksToText(blocks)}${contactLine(meta)}`);
    await saveHistory(storage, [...history, { role: "user", content: blocks }]);
    await finish();
    return;
  }

  for (const text of result.replies.length ? result.replies : [TECHNICAL_ISSUE_REPLY]) await reply(text);
  answered = result.replies.length > 0;
  // Le texte part d'abord (références, quantités) ; la version vocale suit.
  const voice = tenant.voiceReplies ?? "after-voice";
  const speakNow = voice === "always" || (voice === "after-voice" && pending.some((m) => m.kind === "audio"));
  if (deps.speak && sink.sendAudio && speakNow && result.replies.length && !result.refused) {
    try {
      const audio = await deps.speak(result.replies.join("\n"));
      if (audio) {
        await sink.sendAudio(audio.bytes, audio.mimeType);
        sent.push({ from: "wakil", text: "[Réponse vocale]", at: now });
      }
    } catch (err) {
      log("Réponse vocale échouée", err);
    }
  }
  for (const l of links) await sink.sendLink!(l.label, l.url).catch((e) => log("Envoi du lien échoué", e));
  await saveHistory(storage, [...history, ...result.newMessages]);
  await finish();
  if (!meta.test && !result.refused) await shadowBrain(deps, history, blocks, result.newMessages, now, log);
}

/**
 * Mode ombre : Wakil Brain devine ce qu'il faudrait faire, on le compare à ce que Claude a fait.
 * Après les réponses au client, et toute erreur est ignorée : le client n'est jamais touché.
 */
async function shadowBrain(
  deps: EngineDeps,
  history: MessageParam[],
  blocks: BlockParam[],
  newMessages: MessageParam[],
  now: number,
  log: (message: string, err?: unknown) => void,
) {
  if (!deps.brain || !deps.inbox?.brainSample) return;
  try {
    const context = anonymize(lastAssistantText(history)).slice(-500);
    const text = anonymize(blocksToText(blocks)).slice(0, 1000);
    const prediction = deps.brain(context, text);
    const toolNames = newMessages
      .filter((m) => m.role === "assistant" && Array.isArray(m.content))
      .flatMap((m) => (m.content as BlockParam[]).filter((b) => b.type === "tool_use").map((b) => (b as { name: string }).name));
    await deps.inbox.brainSample({
      at: now,
      context,
      text,
      predicted: prediction.label,
      confidence: prediction.confidence,
      teacher: claudeAction(toolNames),
    });
  } catch (err) {
    log("Wakil Brain (mode ombre) a échoué", err);
  }
}

function lastAssistantText(history: MessageParam[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role !== "assistant") continue;
    if (typeof m.content === "string") return m.content;
    const text = m.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
    if (text) return text;
  }
  return "";
}

async function saveHistory(storage: ConversationStorage, messages: MessageParam[]) {
  await storage.put("history", trimHistory(sanitizeHistory(messages)));
}

/**
 * Garde un numéro au format international, chiffres seuls. Un numéro local
 * (10 chiffres au plus, sans l'indicatif) reçoit l'indicatif par défaut.
 */
export function normalizePhone(raw: string | undefined, defaultCountryCode?: string): string | undefined {
  if (!raw) return undefined;
  const international = /^\s*(\+|00)/.test(raw);
  let digits = raw.replace(/\D/g, "");
  if (raw.trim().startsWith("00")) digits = digits.slice(2);
  if (!international && defaultCountryCode && digits.length <= 10 && !digits.startsWith(defaultCountryCode)) {
    digits = defaultCountryCode + digits;
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : undefined;
}

async function toContentBlocks(
  m: IncomingMessage,
  whatsapp: WhatsAppSender,
  transcribe: Transcriber,
  hint: string,
  log: (message: string, err?: unknown) => void,
): Promise<BlockParam[]> {
  switch (m.kind) {
    case "text":
      return m.text?.trim() ? [{ type: "text", text: m.text }] : [];
    case "audio": {
      try {
        const media = await whatsapp.downloadMedia(m.mediaId ?? "");
        const text = await transcribe(media.bytes, media.mimeType, hint);
        if (text) return [{ type: "text", text: `[Message vocal, transcription automatique] ${text}` }];
        log(`Transcription vide (${media.mimeType}, ${media.bytes.length} octets)`);
      } catch (err) {
        log("Transcription échouée", err);
      }
      return [{ type: "text", text: "[Message vocal impossible à comprendre : demande au client de répéter ou d'écrire]" }];
    }
    case "image": {
      const caption: BlockParam[] = m.text?.trim() ? [{ type: "text", text: m.text }] : [];
      try {
        const media = await whatsapp.downloadMedia(m.mediaId ?? "");
        const type = media.mimeType.split(";")[0].trim();
        if (IMAGE_TYPES.has(type)) {
          return [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: type as "image/jpeg" | "image/png" | "image/gif" | "image/webp",
                data: bytesToBase64(media.bytes),
              },
            },
            ...caption,
          ];
        }
      } catch (err) {
        log("Téléchargement de la photo échoué", err);
      }
      return [{ type: "text", text: "[Photo reçue mais illisible]" }, ...caption];
    }
    case "location": {
      const l = m.location!;
      const label = [l.name, l.address].filter(Boolean).join(", ");
      return [
        {
          type: "text",
          text: `[Position partagée par le client] ${label} https://maps.google.com/?q=${l.latitude},${l.longitude}`.trim(),
        },
      ];
    }
    default:
      return [
        {
          type: "text",
          text: `[Le client a envoyé un message de type "${m.rawType}", non pris en charge : propose-lui d'écrire ou d'envoyer un vocal]`,
        },
      ];
  }
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 300);
}

function blocksToText(blocks: BlockParam[]): string {
  return blocks.map((b) => (b.type === "text" ? b.text : b.type === "image" ? "[Photo]" : "")).filter(Boolean).join("\n");
}

function who(meta: ConversationMeta): string {
  const phone = meta.customerPhone ? `+${meta.customerPhone}` : "visiteur du site web, numéro inconnu";
  return meta.customerName ? `${meta.customerName} (${phone})` : phone;
}

function contactLine(meta: ConversationMeta): string {
  return meta.customerPhone ? `\nRépondre : ${waLink(meta.customerPhone)}` : "";
}

function waLink(phone: string, text?: string): string {
  return `https://wa.me/${phone}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

/** Numéro WhatsApp public de l'entreprise : celui relié à Wakil, sinon celui affiché sur son site. */
export function businessWhatsApp(tenant: Tenant, catalog: Catalog): string | undefined {
  return normalizePhone(tenant.whatsapp?.displayPhone || catalog.info.phone, tenant.defaultCountryCode);
}

/** Récapitulatif que le visiteur du site envoie lui-même sur WhatsApp. */
export function formatOrderForCustomer(tenant: Tenant, order: Order): string {
  const lines = [
    `Bonjour ${tenant.businessName}, voici ma demande faite sur votre site (réf. ${order.reference}) :`,
    ...order.items.map((i) => `• ${i.productName} : ${i.quantity} ${i.unit}${i.quantity > 1 ? "s" : ""}`),
    order.fulfilment === "livraison" ? `Livraison : ${order.deliveryLocation}` : "Enlèvement sur site",
  ];
  if (order.desiredDate) lines.push(`Date souhaitée : ${order.desiredDate}`);
  if (order.notes) lines.push(`Notes : ${order.notes}`);
  lines.push(`Nom : ${order.customerName}`);
  return lines.join("\n");
}

export function formatOrderForOwner(order: Order): string {
  const lines = [
    `🛒 Nouvelle demande Wakil · Réf ${order.reference}${order.channel === "web" ? " · via le site web" : ""}`,
    `Client : ${order.customerName} (+${order.customerPhone})`,
    ...order.items.map((i) => `• ${i.productName} : ${i.quantity} ${i.unit}${i.quantity > 1 ? "s" : ""}`),
    order.fulfilment === "livraison" ? `Livraison : ${order.deliveryLocation}` : "Enlèvement sur site",
  ];
  if (order.desiredDate) lines.push(`Date souhaitée : ${order.desiredDate}`);
  if (order.notes) lines.push(`Notes : ${order.notes}`);
  lines.push(`Répondre : ${waLink(order.customerPhone)}`);
  return lines.join("\n");
}

/**
 * Prévient le patron. Avec un modèle approuvé (ownerNotifyTemplate), le message passe
 * même hors de la fenêtre de 24 h ; les variables d'un modèle ne peuvent pas contenir
 * de saut de ligne, d'où la mise sur une ligne.
 */
async function sendToOwner(deps: EngineDeps, text: string) {
  const { tenant, whatsapp } = deps;
  if (!tenant.ownerPhone) return; // démonstration : personne à prévenir
  // Le patron dont le numéro est celui de l'assistant (coexistence) ne peut pas s'écrire à lui-même :
  // il suit commandes et demandes dans l'application Wakil.
  if (tenant.ownerPhone === tenant.whatsapp?.displayPhone?.replace(/\D/g, "")) return;
  const template = tenant.ownerNotifyTemplate;
  if (!template) return whatsapp.sendText(tenant.ownerPhone, text);
  const oneLine = text.replace(/\s*\n\s*/g, " | ").replace(/\s{2,}/g, " ").slice(0, 1000);
  return whatsapp.sendTemplate(tenant.ownerPhone, template.name, template.language, [oneLine]);
}

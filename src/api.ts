import { callFlowDeps, startOutboundCall } from "./call/flow";
import { WhatsAppCalls } from "./call/whatsapp-calls";
import { createToken, hashPassword, samePassword, verifyPassword, verifyToken, type Role } from "./auth";
import { loadCatalog } from "./catalog";
import { completeWhatsappSignup, parseTenantInput, TENANT_ID_RE } from "./companies";
import { defaultBrain } from "./brain";
import { checkClaude, checkWhatsApp } from "./diagnostic";
import { MetaError, registerHostedNumber, requestHostedCode, verifyHostedCode } from "./hosted-number";
import type { InboxDO } from "./inbox-do";
import { notifyWakilTeam } from "./leads";
import { LEAD_STATUSES, ORDER_STATUSES, type LeadStatus, type OrderStatus } from "./inbox-types";
import { INBOX_NAME, webConversation } from "./names";
import { configTenantIds, invalidateTenants, listTenants, tenantById, whatsappTokenFor } from "./registry";
import { handleSignup } from "./signup";
import { handleStudio, studioExport } from "./studio/route";
import { changeSubscription, startTrial, subscriptionView } from "./subscription";
import { PLANS, type Env, type HostedNumber, type Plan, type Tenant } from "./types";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * API de l'application (/app). Tout passe par un jeton de session, sauf /api/login et
 * /api/signup (inscription d'une nouvelle entreprise, avec un essai gratuit).
 * L'administrateur voit toutes les entreprises ; un patron ne voit que la sienne.
 */
export async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const secret = env.ADMIN_PASSWORD;
  if (!secret) return json({ error: "not_configured" }, 503);
  const route = url.pathname.slice("/api/".length).split("/").map(decodeURIComponent);
  const method = request.method;
  const inbox = env.INBOX.get(env.INBOX.idFromName(INBOX_NAME));
  const body = method === "POST" ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};

  if (route[0] === "signup" && method === "POST") return handleSignup(request, env, url, body, Date.now());
  // Le lien d'export du studio s'ouvre sans session : le notebook d'entraînement n'en a pas.
  if (route[0] === "studio" && route[1] === "export" && route[2] && method === "GET") return studioExport(env, route[2]);

  if (route[0] === "login" && method === "POST") {
    if (env.CHAT_LIMITER) {
      const { success } = await env.CHAT_LIMITER.limit({ key: `login:${request.headers.get("cf-connecting-ip") ?? "inconnu"}` });
      if (!success) return json({ error: "rate_limited" }, 429);
    }
    const login = typeof body.login === "string" ? body.login.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    let role: Role | null = null;
    if (!login || login === "admin") {
      if (await samePassword(password, secret)) role = { kind: "admin" };
    } else if (TENANT_ID_RE.test(login)) {
      const stored = await inbox.tenantSecrets(login);
      if (stored?.passwordHash && (await verifyPassword(password, stored.passwordHash))) role = { kind: "tenant", tenantId: login };
    }
    if (!role) return json({ error: "wrong_password" }, 401);
    return json({ token: await createToken(secret, role, Date.now()) });
  }

  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const role = await verifyToken(secret, token, Date.now());
  if (!role) return json({ error: "unauthorized" }, 401);
  const isAdmin = role.kind === "admin";
  // Un patron dont l'entreprise a été supprimée n'a plus accès.
  if (role.kind === "tenant" && !(await tenantById(env, role.tenantId))) return json({ error: "unauthorized" }, 401);

  const asked = url.searchParams.get("tenant") ?? (typeof body.tenant === "string" ? body.tenant : "");
  const tenant = await tenantById(env, role.kind === "tenant" ? role.tenantId : asked);
  const mine = (tenantId: string) => isAdmin || (role.kind === "tenant" && role.tenantId === tenantId);
  const adminOnly = () => json({ error: "forbidden" }, 403);

  if (route[0] === "studio") return isAdmin ? handleStudio(request, env, url, route.slice(1)) : adminOnly();

  switch (`${method} ${route[0]}`) {
    case "GET me":
      return json({
        role: role.kind,
        tenantId: role.kind === "tenant" ? role.tenantId : null,
        metaSignup: env.META_APP_ID && env.META_CONFIG_ID ? { appId: env.META_APP_ID, configId: env.META_CONFIG_ID } : null,
      });

    case "GET tenants":
      return json(
        (await listTenants(env))
          .filter((t) => mine(t.id))
          .map((t) => ({
            id: t.id,
            businessName: t.businessName,
            assistantName: t.assistantName,
            demo: !!t.demo,
            subscription: subscriptionView(t, Date.now()),
          })),
      );

    case "GET overview": {
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      const overview = await inbox.overview(tenant.id, Date.now());
      return json(isAdmin ? overview : { ...overview, newLeads: 0 });
    }

    case "GET results": {
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      const days = Number(url.searchParams.get("days") ?? 7);
      if (!Number.isInteger(days) || days < 1 || days > 365) return json({ error: "bad_days" }, 400);
      const to = Date.now();
      return json(await inbox.results(tenant.id, to - days * 86_400_000, to));
    }

    case "GET conversations": {
      if (route[1]) {
        const key = route[1];
        const row = await inbox.getConversation(key);
        if (!row || !mine(row.tenant)) return json({ error: "not_found" }, 404);
        const transcript = await env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(key)).transcript();
        return json({ ...row, log: transcript.log, handoffUntil: transcript.handoffUntil });
      }
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      return json(await inbox.listConversations(tenant.id, url.searchParams.get("q") ?? ""));
    }

    case "POST conversations": {
      const [, key, action] = route;
      const row = key ? await inbox.getConversation(key) : null;
      if (!row || !mine(row.tenant)) return json({ error: "not_found" }, 404);
      const conversation = env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(key));
      if (action === "pause") {
        await conversation.pause((await tenantById(env, row.tenant))?.handoffHours ?? 12);
        return json({ ok: true });
      }
      if (action === "resume") {
        await conversation.resume();
        return json({ ok: true });
      }
      if (action === "reply") {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.length > 4000) return json({ error: "bad_request" }, 400);
        const result = await conversation.teamReply(text);
        return json(result, result.ok ? 200 : 409);
      }
      // L'équipe fait appeler le client par Wakil sur WhatsApp (avec son autorisation, demandée au besoin).
      if (action === "call") {
        if (row.channel !== "whatsapp") return json({ error: "web_channel" }, 409);
        const callTenant = await tenantById(env, row.tenant);
        if (!callTenant) return json({ error: "not_found" }, 404);
        try {
          const result = await startOutboundCall(callFlowDeps(env), callTenant, row.customerId);
          return json(result);
        } catch (err) {
          return json({ error: "meta_error", message: (err as Error).message }, 502);
        }
      }
      return json({ error: "not_found" }, 404);
    }

    case "GET orders":
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      return json(await inbox.listOrders(tenant.id));

    case "POST orders": {
      const status = body.status as OrderStatus;
      if (!route[1] || !ORDER_STATUSES.includes(status)) return json({ error: "bad_request" }, 400);
      const owner = await inbox.orderTenant(route[1]);
      if (!owner || !mine(owner)) return json({ error: "not_found" }, 404);
      return (await inbox.setOrderStatus(route[1], status)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    }

    case "GET leads":
      return isAdmin ? json(await inbox.listLeads()) : adminOnly();

    // Wakil Brain en mode ombre : accord avec Claude (route[1] vide) ou export pour l'entraîner (route[1] = "export").
    case "GET brain": {
      if (!isAdmin) return adminOnly();
      const only = url.searchParams.get("tenant") || null;
      if (route[1] === "export") {
        const samples = (await inbox.brainSamples(only, 20000)).map(({ context, text, predicted, teacher, at }) => ({ context, text, predicted, teacher, at }));
        return json({ format: "wakil-brain-samples-1", samples });
      }
      return json({ stats: await inbox.brainStats(only), model: defaultBrain().metadata });
    }

    case "POST leads": {
      if (!isAdmin) return adminOnly();
      const status = body.status as LeadStatus;
      if (!/^\d+$/.test(route[1] ?? "") || !LEAD_STATUSES.includes(status)) return json({ error: "bad_request" }, 400);
      return (await inbox.setLeadStatus(Number(route[1]), status)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
    }

    case "POST test-chat": {
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      const session = typeof body.session === "string" ? body.session : "";
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!SESSION_RE.test(session) || !text || text.length > 1000) return json({ error: "bad_request" }, 400);
      const stub = env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(webConversation(tenant.id, `test-${session}`)));
      return json({ replies: await stub.chat(tenant.id, `test-${session}`, text, { test: true }) });
    }

    case "GET diagnostic":
      return isAdmin ? json(await checkClaude(env)) : adminOnly();

    case "GET diagnostic-whatsapp":
      if (!isAdmin) return adminOnly();
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      return json(await checkWhatsApp(env, tenant, (await inbox.tenantSecrets(tenant.id))?.whatsappToken ?? null));

    case "GET settings": {
      if (!tenant) return json({ error: "unknown_tenant" }, 404);
      let products: { name: string; available: boolean; price: string; unit: string }[] = [];
      let catalogError = false;
      let infoFilled = false;
      try {
        const catalog = await loadCatalog(tenant);
        products = catalog.products.map(({ name, available, price, unit }) => ({ name, available, price, unit }));
        infoFilled = !!(catalog.info.hours || catalog.info.address || catalog.info.about);
      } catch {
        catalogError = true;
      }
      return json({
        isAdmin,
        businessName: tenant.businessName,
        assistantName: tenant.assistantName,
        whatsappConfigured: !!tenant.whatsapp,
        whatsappPhone: tenant.whatsapp?.displayPhone ?? null,
        ownerPhone: tenant.ownerPhone,
        webhookUrl: `${url.origin}/webhook`,
        widgetSnippet: `<script src="${url.origin}/wakil-chat.js" data-tenant="${tenant.id}" defer></script>`,
        webOrigins: tenant.webOrigins ?? [],
        catalogUrl: tenant.catalog.productsUrl ?? null,
        products,
        catalogError,
        infoFilled,
        model: env.CLAUDE_MODEL ?? "claude-opus-5-5",
      });
    }

    case "GET companies":
    case "POST companies":
      if (role.kind === "tenant" && !ownCompanyRoute(method, route.slice(1), body, role.tenantId)) return adminOnly();
      return handleCompanies(method, route.slice(1), body, env, url);
  }
  return json({ error: "not_found" }, 404);
}

/**
 * Ce qu'un patron peut faire sur sa propre entreprise : lire et modifier sa fiche,
 * connecter son WhatsApp par l'inscription de Meta, ou le délier. Le reste (liste,
 * création, mot de passe, suppression, liaison à la main, abonnement) reste à l'administrateur.
 */
function ownCompanyRoute(method: string, [id, action, step]: string[], body: Record<string, unknown>, own: string): boolean {
  if (method === "GET") return id === own && !action;
  if (!id) return body.id === own;
  return id === own && action === "whatsapp" && (step === "signup" || step === "disconnect" || step === "verify");
}

/** Entreprises : liste, fiche, mot de passe du patron, WhatsApp, abonnement. */
async function handleCompanies(
  method: string,
  [id, action, step]: string[],
  body: Record<string, unknown>,
  env: Env,
  url: URL,
): Promise<Response> {
  const inbox = env.INBOX.get(env.INBOX.idFromName(INBOX_NAME));
  const fromConfig = configTenantIds();
  const stored = new Map((await inbox.listTenants()).map((s) => [s.tenant.id, s]));
  const describe = (t: Tenant) => ({
    tenant: t,
    inConfig: fromConfig.has(t.id),
    editedInApp: stored.has(t.id),
    hasPassword: !!stored.get(t.id)?.hasPassword,
    hasWhatsappToken: !!stored.get(t.id)?.hasWhatsappToken,
  });
  const saved = async (t: Tenant) => {
    await inbox.saveTenant(t, Date.now());
    invalidateTenants();
    return json(describe(t));
  };

  if (method === "GET") {
    if (!id) return json((await listTenants(env)).map(describe));
    const t = await tenantById(env, id);
    return t ? json(describe(t)) : json({ error: "not_found" }, 404);
  }

  // Création ou modification de la fiche
  if (!id || id === "new") {
    const creating = id === "new";
    const existing = creating ? undefined : await tenantById(env, String(body.id ?? ""));
    if (creating && (await tenantById(env, String(body.id ?? "")))) return json({ error: "already_exists", field: "id" }, 409);
    if (!creating && !existing) return json({ error: "not_found" }, 404);
    const parsed = parseTenantInput(body, existing);
    return "error" in parsed ? json(parsed, 400) : saved(parsed);
  }

  const tenant = await tenantById(env, id);
  if (!tenant) return json({ error: "not_found" }, 404);
  // Une entreprise du fichier de configuration a besoin d'une ligne en base pour ses secrets.
  if (!stored.has(id)) await inbox.saveTenant(tenant, Date.now());

  if (action === "password") {
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 8 || password.length > 200) return json({ error: "weak_password", field: "password" }, 400);
    await inbox.setTenantPassword(id, await hashPassword(password));
    return json({ ok: true, login: id });
  }

  if (action === "subscription") {
    if (!tenant.subscription) return json({ error: "no_subscription" }, 400);
    const plan = PLANS.find((p) => p === body.plan) as Plan | undefined;
    const count = (v: unknown, max: number) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
    return saved({
      ...tenant,
      subscription: changeSubscription(tenant.subscription, { plan, trialDays: count(body.trialDays, 60), paidMonths: count(body.paidMonths, 12) }, Date.now()),
    });
  }

  // Active les appels WhatsApp sur le numéro de l'entreprise (icône d'appel dans WhatsApp).
  if (action === "calling") {
    const pnid = tenant.whatsapp?.phoneNumberId;
    if (!pnid) return json({ error: "no_whatsapp" }, 400);
    try {
      await new WhatsAppCalls(await whatsappTokenFor(env, tenant), pnid, env.GRAPH_API_VERSION).enableCalling();
      return json({ ok: true });
    } catch (err) {
      return json({ error: "meta_error", message: (err as Error).message }, 502);
    }
  }

  if (action === "delete") {
    await inbox.deleteTenant(id);
    invalidateTenants();
    // Une entreprise du fichier de configuration revient simplement à sa version d'origine.
    return json({ ok: true, revertedToConfig: fromConfig.has(id) });
  }

  if (action === "whatsapp") {
    const others = (await listTenants(env)).filter((t) => t.id !== id);
    if (step === "disconnect") {
      await inbox.setTenantWhatsappSecrets(id, null, null);
      const { whatsapp: _removed, ...rest } = tenant;
      return saved(rest);
    }
    if (step === "hosted" || step === "verify") return hostedNumberStep(step, tenant, others, body, env, inbox, saved, url);
    if (step === "signup") {
      if (!env.META_APP_ID || !env.WHATSAPP_APP_SECRET) return json({ error: "meta_not_configured" }, 400);
      const code = String(body.code ?? ""), phoneNumberId = String(body.phoneNumberId ?? ""), wabaId = String(body.wabaId ?? "");
      const coexistence = body.coexistence === true;
      if (!code || (phoneNumberId && !/^\d{5,25}$/.test(phoneNumberId)) || !/^\d{5,25}$/.test(wabaId)) return json({ error: "bad_request" }, 400);
      if (phoneNumberId && others.some((t) => t.whatsapp?.phoneNumberId === phoneNumberId)) return json({ error: "number_in_use" }, 409);
      try {
        const result = await completeWhatsappSignup({
          appId: env.META_APP_ID,
          appSecret: env.WHATSAPP_APP_SECRET,
          apiVersion: env.GRAPH_API_VERSION ?? "v23.0",
          code,
          ...(phoneNumberId ? { phoneNumberId } : {}),
          wabaId,
          coexistence,
        });
        if (others.some((t) => t.whatsapp?.phoneNumberId === result.phoneNumberId)) return json({ error: "number_in_use" }, 409);
        await inbox.setTenantWhatsappSecrets(id, result.token, result.pin);
        if (result.syncError) console.error(`Synchronisation WhatsApp Business de ${id} échouée`, result.syncError);
        return saved({
          ...tenant,
          whatsapp: { phoneNumberId: result.phoneNumberId, wabaId, displayPhone: result.displayPhone, ...(coexistence ? { coexistence: true } : {}) },
        });
      } catch (err) {
        return json({ error: "meta_error", message: (err as Error).message }, 502);
      }
    }
    // Liaison à la main : numéro géré dans le compte WhatsApp de la plateforme (ou jeton fourni).
    const phoneNumberId = String(body.phoneNumberId ?? "").trim();
    if (!/^\d{5,25}$/.test(phoneNumberId)) return json({ error: "invalid", field: "phoneNumberId" }, 400);
    if (others.some((t) => t.whatsapp?.phoneNumberId === phoneNumberId)) return json({ error: "number_in_use" }, 409);
    const token = typeof body.token === "string" && body.token.trim() ? body.token.trim() : null;
    await inbox.setTenantWhatsappSecrets(id, token, null);
    const displayPhone = typeof body.displayPhone === "string" ? body.displayPhone.trim().slice(0, 30) : "";
    return saved({ ...tenant, whatsapp: { phoneNumberId, ...(displayPhone ? { displayPhone } : {}) } });
  }

  void url;
  return json({ error: "not_found" }, 404);
}

/**
 * Numéro hébergé par Wakil (demandé à l'inscription) :
 *   POST companies/:id/whatsapp/hosted { method: "SMS" | "VOICE" }   l'équipe valide : ajout du numéro et envoi du code
 *   POST companies/:id/whatsapp/verify { code }                       le patron saisit le code : Wakil répond sur ce numéro
 */
async function hostedNumberStep(
  step: "hosted" | "verify",
  tenant: Tenant,
  others: Tenant[],
  body: Record<string, unknown>,
  env: Env,
  inbox: DurableObjectStub<InboxDO>,
  saved: (t: Tenant) => Promise<Response>,
  url: URL,
): Promise<Response> {
  const request = tenant.hostedNumber;
  if (!request) return json({ error: "no_request" }, 400);
  if (request.state === "connected") return json({ error: "already_connected" }, 409);
  if (!env.WHATSAPP_WABA_ID || !env.WHATSAPP_TOKEN) return json({ error: "waba_not_configured" }, 400);
  const ctx = { apiVersion: env.GRAPH_API_VERSION ?? "v23.0", token: env.WHATSAPP_TOKEN };
  const now = Date.now();
  const { error: _previous, ...current } = request;
  const fail = async (err: unknown, changes: Partial<HostedNumber> = {}) => {
    const message = (err as Error).message || "Erreur Meta";
    await inbox.saveTenant({ ...tenant, hostedNumber: { ...current, ...changes, error: message } }, now);
    invalidateTenants();
    return message;
  };

  // Numéro vérifié : on l'active et Wakil répond dessus.
  const connect = async (phoneNumberId: string) => {
    if (others.some((t) => t.whatsapp?.phoneNumberId === phoneNumberId)) return json({ error: "number_in_use" }, 409);
    let registered: { pin: string; displayPhone?: string };
    try {
      registered = await registerHostedNumber(ctx, phoneNumberId);
    } catch (err) {
      return json({ error: "meta_error", message: await fail(err, { phoneNumberId, state: "verified" }) }, 502);
    }
    await inbox.setTenantWhatsappSecrets(tenant.id, null, registered.pin);
    // L'essai gratuit commence le jour où Wakil répond vraiment sur WhatsApp.
    const subscription =
      tenant.subscription && subscriptionView(tenant, now).status === "trial" ? startTrial(tenant.subscription.plan, now) : tenant.subscription;
    const response = await saved({
      ...tenant,
      whatsapp: { phoneNumberId, wabaId: env.WHATSAPP_WABA_ID!, ...(registered.displayPhone ? { displayPhone: registered.displayPhone } : {}) },
      hostedNumber: { ...current, phoneNumberId, state: "connected", connectedAt: now },
      ...(subscription ? { subscription } : {}),
    });
    await notifyWakilTeam(env, `✅ ${tenant.businessName} : Wakil répond maintenant sur +${request.phone}.\n${url.origin}/app/#entreprises/${encodeURIComponent(tenant.id)}`).catch(() => {});
    return response;
  };

  if (step === "hosted") {
    const method = body.method === "VOICE" ? "VOICE" : "SMS";
    if (request.state === "verified" && request.phoneNumberId) return connect(request.phoneNumberId);
    try {
      const { phoneNumberId, alreadyVerified } = await requestHostedCode(
        { ...ctx, wabaId: env.WHATSAPP_WABA_ID },
        { phone: request.phone, countryCode: request.countryCode, displayName: tenant.businessName, phoneNumberId: request.phoneNumberId, method },
      );
      if (alreadyVerified) return connect(phoneNumberId);
      return saved({ ...tenant, hostedNumber: { ...current, phoneNumberId, state: "code_sent", codeMethod: method, codeSentAt: now } });
    } catch (err) {
      const phoneNumberId = (err as MetaError).phoneNumberId ?? request.phoneNumberId;
      return json({ error: "meta_error", message: await fail(err, phoneNumberId ? { phoneNumberId } : {}) }, 502);
    }
  }

  const code = String(body.code ?? "").replace(/\D/g, "");
  if (!/^\d{6}$/.test(code)) return json({ error: "invalid", field: "code" }, 400);
  if (request.state !== "code_sent" || !request.phoneNumberId) return json({ error: "no_code_requested" }, 400);
  try {
    await verifyHostedCode(ctx, request.phoneNumberId, code);
  } catch (err) {
    return json({ error: "wrong_code", message: await fail(err) }, 400);
  }
  return connect(request.phoneNumberId);
}

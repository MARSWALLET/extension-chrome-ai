import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { EmailDto } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import { requireAuth } from "./auth.js";
import type { WsHub } from "../ws/hub.js";

const UuidParamSchema = z.object({ id: z.uuid() });

const SendEmailBodySchema = z.object({
  to: z.string().trim().min(3).max(320),
  subject: z.string().trim().min(1).max(300),
  body: z.string().min(1).max(100_000),
  from: z.string().trim().min(3).max(320).optional(),
  html: z.boolean().default(false),
});

export function toEmailDto(row: typeof schema.emails.$inferSelect): EmailDto {
  return {
    id: row.id,
    direction: row.direction,
    fromAddress: row.fromAddress,
    toAddress: row.toAddress,
    subject: row.subject,
    plainBody: row.plainBody,
    htmlBody: row.htmlBody,
    messageId: row.messageId,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function sendPostalEmail(params: {
  config: ServerConfig;
  db: Database;
  to: string;
  subject: string;
  body: string;
  from?: string;
  html?: boolean;
}): Promise<{ ok: true; email: EmailDto; postalResult: unknown } | { ok: false; error: string }> {
  const { config, db, to, subject, body, from, html = false } = params;

  if (!config.POSTAL_BASE_URL || !config.POSTAL_API_KEY) {
    return {
      ok: false,
      error: "Postal is not configured. Set POSTAL_BASE_URL, POSTAL_API_KEY, and POSTAL_FROM_EMAIL on the server.",
    };
  }

  const fromAddress = from?.trim() || config.POSTAL_FROM_EMAIL;
  if (!fromAddress) {
    return {
      ok: false,
      error: "No sender address provided and POSTAL_FROM_EMAIL is not set.",
    };
  }

  const payload: Record<string, unknown> = {
    to: to.split(",").map((s) => s.trim()).filter(Boolean),
    from: fromAddress,
    subject,
    ...(html ? { html_body: body } : { plain_body: body }),
  };

  const res = await fetch(`${config.POSTAL_BASE_URL}/api/v1/send/message`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Server-API-Key": config.POSTAL_API_KEY,
    },
    body: JSON.stringify(payload),
  });

  const json = (await res.json().catch(() => ({}))) as {
    status?: string;
    data?: { message_id?: string; message?: string; messages?: Record<string, { id?: number; token?: string }> };
  };

  if (!res.ok || json.status === "error") {
    return {
      ok: false,
      error: json.data?.message || `Postal send failed (${res.status})`,
    };
  }

  const [saved] = await db
    .insert(schema.emails)
    .values({
      direction: "outbound",
      fromAddress,
      toAddress: to,
      subject,
      plainBody: html ? "" : body,
      htmlBody: html ? body : null,
      messageId: json.data?.message_id ?? null,
    })
    .returning();

  if (!saved) {
    return { ok: false, error: "Email sent via Postal, but failed to save to database." };
  }

  return { ok: true, email: toEmailDto(saved), postalResult: json.data ?? json };
}

function extractAddress(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map(extractAddress).filter(Boolean).join(", ");
  }
  if (value && typeof value === "object" && "email" in value) {
    return String((value as { email: unknown }).email ?? "");
  }
  return "";
}

export function registerEmailRoutes(
  app: FastifyInstance,
  config: ServerConfig,
  db: Database,
  hub: WsHub,
) {
  app.get("/api/emails", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const rows = await db
      .select()
      .from(schema.emails)
      .orderBy(desc(schema.emails.createdAt))
      .limit(100);

    return reply.send({
      configured: Boolean(config.POSTAL_BASE_URL && config.POSTAL_API_KEY),
      fromEmail: config.POSTAL_FROM_EMAIL ?? null,
      emails: rows.map(toEmailDto),
    });
  });

  app.post("/api/emails/send", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const parsed = SendEmailBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Recipient, subject, and body are required." });
    }

    const result = await sendPostalEmail({
      config,
      db,
      ...parsed.data,
    });

    if (!result.ok) {
      return reply.code(400).send({ error: result.error });
    }

    return reply.code(201).send({ email: result.email });
  });

  app.delete("/api/emails/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid email ID" });
    }

    await db.delete(schema.emails).where(eq(schema.emails.id, params.data.id));
    return reply.send({ deleted: true });
  });

  // Postal HTTP webhook for incoming messages
  app.post("/api/webhooks/postal", async (request, reply) => {
    if (config.POSTAL_WEBHOOK_SECRET) {
      const headerSecret = request.headers["x-postal-secret"];
      const querySecret = (request.query as Record<string, unknown> | undefined)?.secret;
      const provided =
        typeof headerSecret === "string"
          ? headerSecret
          : typeof querySecret === "string"
            ? querySecret
            : "";
      if (provided !== config.POSTAL_WEBHOOK_SECRET) {
        return reply.code(401).send({ error: "Invalid webhook secret" });
      }
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    const payload =
      body.payload && typeof body.payload === "object"
        ? (body.payload as Record<string, unknown>)
        : body;
    const nestedMsg =
      payload.message && typeof payload.message === "object"
        ? (payload.message as Record<string, unknown>)
        : payload;

    const fromAddress =
      extractAddress(nestedMsg.from) ||
      extractAddress(payload.mail_from) ||
      extractAddress(body.from) ||
      "unknown@unknown";

    const toAddress =
      extractAddress(nestedMsg.to) ||
      extractAddress(payload.rcpt_to) ||
      extractAddress(body.to) ||
      config.POSTAL_FROM_EMAIL ||
      "inbox";

    const subject = String(nestedMsg.subject ?? payload.subject ?? "(no subject)");
    let plainBody = String(nestedMsg.plain_body ?? payload.plain_body ?? payload.text ?? "");
    const htmlBodyRaw = nestedMsg.html_body ?? payload.html_body ?? payload.html;
    const htmlBody = typeof htmlBodyRaw === "string" && htmlBodyRaw ? htmlBodyRaw : null;

    if (!plainBody && typeof payload.message === "string") {
      try {
        plainBody = Buffer.from(payload.message, "base64").toString("utf8");
      } catch {
        plainBody = payload.message;
      }
    }

    const messageIdRaw = nestedMsg.message_id ?? payload.message_id;
    const messageId = typeof messageIdRaw === "string" ? messageIdRaw : null;

    const [saved] = await db
      .insert(schema.emails)
      .values({
        direction: "inbound",
        fromAddress,
        toAddress,
        subject,
        plainBody,
        htmlBody,
        messageId,
      })
      .returning();

    if (saved) {
      hub.broadcastToWeb({
        type: "email_received",
        emailId: saved.id,
        fromAddress: saved.fromAddress,
        toAddress: saved.toAddress,
        subject: saved.subject,
      });
    }

    return reply.send({ ok: true, id: saved?.id ?? null });
  });
}

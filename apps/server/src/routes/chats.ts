import type { FastifyInstance } from "fastify";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { ChatDto } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import { requireAuth } from "./auth.js";
import type { WsHub } from "../ws/hub.js";
import { runAgentTurn } from "../agent/runner.js";

const UuidParamSchema = z.object({ id: z.uuid() });

const CreateChatBodySchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  browserId: z.uuid().nullable().optional(),
  approvalMode: z.enum(["ask_first", "auto"]).default("auto"),
});

const UpdateChatBodySchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  browserId: z.uuid().nullable().optional(),
  approvalMode: z.enum(["ask_first", "auto"]).optional(),
});

const ImageAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(1).max(100),
  dataBase64: z.string().min(1).max(15_000_000),
});

const SendMessageBodySchema = z.object({
  content: z.string().trim().min(1).max(10_000),
  browserId: z.uuid().nullable().optional(),
  browserMode: z.enum(["single", "all"]).default("single"),
  approvalMode: z.enum(["ask_first", "auto"]).optional(),
  images: z.array(ImageAttachmentSchema).max(5).optional(),
});

const UserReplyBodySchema = z.object({
  requestId: z.uuid(),
  skipped: z.boolean().default(false),
  answer: z.string().max(10_000).default(""),
});

const ApprovalBodySchema = z.object({
  requestId: z.uuid(),
  approved: z.boolean(),
});

const ImageResponseBodySchema = z.object({
  requestId: z.uuid(),
  skipped: z.boolean().default(false),
  fileName: z.string().trim().min(1).max(200).optional(),
  mimeType: z.string().trim().min(1).max(100).optional(),
  dataBase64: z.string().min(1).max(15_000_000).optional(),
});

function toChatDto(row: typeof schema.chats.$inferSelect): ChatDto {
  return {
    id: row.id,
    title: row.title,
    browserId: row.browserId,
    approvalMode: row.approvalMode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function registerChatRoutes(
  app: FastifyInstance,
  config: ServerConfig,
  db: Database,
  hub: WsHub,
) {
  app.get("/api/chats", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const rows = await db
      .select()
      .from(schema.chats)
      .orderBy(desc(schema.chats.updatedAt));

    return reply.send({ chats: rows.map(toChatDto) });
  });

  app.post("/api/chats", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const parsed = CreateChatBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid chat payload" });
    }

    const [created] = await db
      .insert(schema.chats)
      .values({
        title: parsed.data.title ?? "New Chat",
        browserId: parsed.data.browserId ?? null,
        approvalMode: parsed.data.approvalMode,
      })
      .returning();

    if (!created) {
      return reply.code(500).send({ error: "Failed to create chat" });
    }

    return reply.code(201).send({ chat: toChatDto(created) });
  });

  app.get("/api/chats/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid chat ID" });
    }

    const [chat] = await db
      .select()
      .from(schema.chats)
      .where(eq(schema.chats.id, params.data.id))
      .limit(1);

    if (!chat) {
      return reply.code(404).send({ error: "Chat not found" });
    }

    const msgRows = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.chatId, chat.id))
      .orderBy(asc(schema.messages.createdAt));

    const runRows = await db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.chatId, chat.id))
      .orderBy(asc(schema.agentRuns.createdAt));

    const runIds = runRows.map((r) => r.id);
    const stepRows =
      runIds.length > 0
        ? await db
            .select()
            .from(schema.actionSteps)
            .where(inArray(schema.actionSteps.runId, runIds))
            .orderBy(asc(schema.actionSteps.createdAt))
        : [];

    return reply.send({
      chat: toChatDto(chat),
      messages: msgRows.map((m) => ({
        id: m.id,
        chatId: m.chatId,
        role: m.role,
        content: m.content,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
        estimatedCostUsd: m.estimatedCostUsd,
        createdAt: m.createdAt.toISOString(),
      })),
      steps: stepRows.map((s) => ({
        id: s.id,
        runId: s.runId,
        stepIndex: s.stepIndex,
        toolName: s.toolName,
        args: s.argsJson,
        result: s.resultJson,
        screenshotDataUrl: s.screenshotDataUrl,
        error: s.error,
        createdAt: s.createdAt.toISOString(),
      })),
    });
  });

  app.patch("/api/chats/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid chat ID" });
    }

    const parsed = UpdateChatBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid update payload" });
    }

    const [updated] = await db
      .update(schema.chats)
      .set({
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.browserId !== undefined ? { browserId: parsed.data.browserId } : {}),
        ...(parsed.data.approvalMode !== undefined ? { approvalMode: parsed.data.approvalMode } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.chats.id, params.data.id))
      .returning();

    if (!updated) {
      return reply.code(404).send({ error: "Chat not found" });
    }

    return reply.send({ chat: toChatDto(updated) });
  });

  app.delete("/api/chats/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid chat ID" });
    }

    await db.delete(schema.chats).where(eq(schema.chats.id, params.data.id));
    return reply.send({ deleted: true });
  });

  app.post("/api/chats/:id/stop", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid chat ID" });
    }

    const stopped = hub.stopChatRun(params.data.id);
    return reply.send({ stopped });
  });

  app.post("/api/chats/:id/user-reply", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const parsed = UserReplyBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid reply payload" });
    }

    const resolved = hub.resolveUserAnswer(parsed.data.requestId, {
      skipped: parsed.data.skipped,
      answer: parsed.data.answer,
    });

    if (!resolved) {
      return reply.code(404).send({ error: "Question already resolved or expired" });
    }
    return reply.send({ ok: true });
  });

  app.post("/api/chats/:id/approval", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const parsed = ApprovalBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid approval payload" });
    }

    const resolved = hub.resolveApproval(parsed.data.requestId, parsed.data.approved);
    if (!resolved) {
      return reply.code(404).send({ error: "Approval request already resolved or expired" });
    }
    return reply.send({ ok: true });
  });

  app.post(
    "/api/chats/:id/image-response",
    { bodyLimit: 20 * 1024 * 1024 },
    async (request, reply) => {
      if (!(await requireAuth(request, reply, config))) return;

      const parsed = ImageResponseBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid image response payload" });
      }

      const resolved = hub.resolveUserImage(parsed.data.requestId, {
        skipped: parsed.data.skipped || !parsed.data.dataBase64,
        image:
          !parsed.data.skipped && parsed.data.dataBase64
            ? {
                fileName: parsed.data.fileName ?? "image.png",
                mimeType: parsed.data.mimeType ?? "image/png",
                dataBase64: parsed.data.dataBase64,
              }
            : undefined,
      });

      if (!resolved) {
        return reply.code(404).send({ error: "Image request already resolved or expired" });
      }
      return reply.send({ ok: true });
    },
  );

  app.post(
    "/api/chats/:id/messages",
    { bodyLimit: 20 * 1024 * 1024 },
    async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid chat ID" });
    }

    const parsed = SendMessageBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Message content is required" });
    }

    const [chat] = await db
      .select()
      .from(schema.chats)
      .where(eq(schema.chats.id, params.data.id))
      .limit(1);

    if (!chat) {
      return reply.code(404).send({ error: "Chat not found" });
    }

    const effectiveBrowserId =
      parsed.data.browserId !== undefined ? parsed.data.browserId : chat.browserId;
    const effectiveApprovalMode = parsed.data.approvalMode ?? chat.approvalMode;

    // Auto-title chat on first message if still "New Chat"
    const nextTitle =
      chat.title === "New Chat"
        ? parsed.data.content.slice(0, 60) + (parsed.data.content.length > 60 ? "…" : "")
        : chat.title;

    if (
      nextTitle !== chat.title ||
      effectiveBrowserId !== chat.browserId ||
      effectiveApprovalMode !== chat.approvalMode
    ) {
      await db
        .update(schema.chats)
        .set({
          title: nextTitle,
          browserId: effectiveBrowserId,
          approvalMode: effectiveApprovalMode,
          updatedAt: new Date(),
        })
        .where(eq(schema.chats.id, chat.id));
    }

    const [userMessage] = await db
      .insert(schema.messages)
      .values({
        chatId: chat.id,
        role: "user",
        content: parsed.data.content,
      })
      .returning();

    try {
      const { assistantMessage, steps } = await runAgentTurn({
        chatId: chat.id,
        browserId: effectiveBrowserId,
        browserMode: parsed.data.browserMode,
        approvalMode: effectiveApprovalMode,
        initialImages: parsed.data.images,
        config,
        db,
        hub,
      });

      return reply.send({
        chatTitle: nextTitle,
        userMessage: userMessage
          ? {
              id: userMessage.id,
              chatId: userMessage.chatId,
              role: userMessage.role,
              content: userMessage.content,
              inputTokens: userMessage.inputTokens,
              outputTokens: userMessage.outputTokens,
              estimatedCostUsd: userMessage.estimatedCostUsd,
              createdAt: userMessage.createdAt.toISOString(),
            }
          : null,
        assistantMessage: {
          id: assistantMessage.id,
          chatId: assistantMessage.chatId,
          role: assistantMessage.role,
          content: assistantMessage.content,
          inputTokens: assistantMessage.inputTokens,
          outputTokens: assistantMessage.outputTokens,
          estimatedCostUsd: assistantMessage.estimatedCostUsd,
          createdAt: assistantMessage.createdAt.toISOString(),
        },
        steps: steps.map((s) => ({
          id: s.id,
          runId: s.runId,
          stepIndex: s.stepIndex,
          toolName: s.toolName,
          args: s.argsJson,
          result: s.resultJson,
          screenshotDataUrl: s.screenshotDataUrl,
          error: s.error,
          createdAt: s.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      app.log.error({ err }, "Agent turn failed");
      const message = err instanceof Error ? err.message : "Agent execution failed";
      return reply.code(500).send({ error: message });
    }
  });
}

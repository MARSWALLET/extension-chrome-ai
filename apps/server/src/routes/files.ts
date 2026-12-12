import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { MdFileDto } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import {
  decodeBase64Payload,
  MAX_LIBRARY_BODY_LIMIT,
  saveLibraryFile,
  toLibraryFileDto,
} from "../files/library.js";
import { requireAuth } from "./auth.js";

const UuidParamSchema = z.object({ id: z.uuid() });

const CreateFileBodySchema = z.object({
  name: z.string().trim().min(1).max(160),
  content: z.string().max(100_000),
  inLibrary: z.boolean().default(true),
});

const UpdateFileBodySchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  content: z.string().max(100_000).optional(),
  inLibrary: z.boolean().optional(),
});

function toMdFileDto(row: typeof schema.mdFiles.$inferSelect): MdFileDto {
  return {
    id: row.id,
    name: row.name,
    content: row.content,
    inLibrary: row.inLibrary,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function registerFileRoutes(
  app: FastifyInstance,
  config: ServerConfig,
  db: Database,
) {
  app.get("/api/files", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const rows = await db
      .select()
      .from(schema.mdFiles)
      .orderBy(desc(schema.mdFiles.updatedAt));

    return reply.send({ files: rows.map(toMdFileDto) });
  });

  app.post("/api/files", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const parsed = CreateFileBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "File name and content are required." });
    }

    const cleanName = parsed.data.name.endsWith(".md")
      ? parsed.data.name
      : `${parsed.data.name}.md`;

    const [created] = await db
      .insert(schema.mdFiles)
      .values({
        name: cleanName,
        content: parsed.data.content,
        inLibrary: parsed.data.inLibrary,
      })
      .returning();

    if (!created) {
      return reply.code(500).send({ error: "Failed to save reference file." });
    }

    return reply.code(201).send({ file: toMdFileDto(created) });
  });

  app.patch("/api/files/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid file ID" });
    }

    const parsed = UpdateFileBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid file update payload" });
    }

    const nextName =
      parsed.data.name !== undefined
        ? parsed.data.name.endsWith(".md")
          ? parsed.data.name
          : `${parsed.data.name}.md`
        : undefined;

    const [updated] = await db
      .update(schema.mdFiles)
      .set({
        ...(nextName !== undefined ? { name: nextName } : {}),
        ...(parsed.data.content !== undefined ? { content: parsed.data.content } : {}),
        ...(parsed.data.inLibrary !== undefined ? { inLibrary: parsed.data.inLibrary } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.mdFiles.id, params.data.id))
      .returning();

    if (!updated) {
      return reply.code(404).send({ error: "Reference file not found" });
    }

    return reply.send({ file: toMdFileDto(updated) });
  });

  app.delete("/api/files/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;

    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid file ID" });
    }

    await db.delete(schema.mdFiles).where(eq(schema.mdFiles.id, params.data.id));
    return reply.send({ deleted: true });
  });

  const CreateLibraryBodySchema = z.object({
    name: z.string().trim().min(1).max(200),
    mimeType: z
      .string()
      .trim()
      .max(120)
      .optional()
      .transform((v) => (v && v.length > 0 ? v : "application/octet-stream")),
    dataBase64: z.string().min(1),
  });

  app.get("/api/library", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;
    const rows = await db
      .select({
        id: schema.libraryFiles.id,
        name: schema.libraryFiles.name,
        mimeType: schema.libraryFiles.mimeType,
        sizeBytes: schema.libraryFiles.sizeBytes,
        extractedText: schema.libraryFiles.extractedText,
        source: schema.libraryFiles.source,
        createdAt: schema.libraryFiles.createdAt,
        updatedAt: schema.libraryFiles.updatedAt,
      })
      .from(schema.libraryFiles)
      .orderBy(desc(schema.libraryFiles.updatedAt));

    return reply.send({
      files: rows.map((row) => toLibraryFileDto(row)),
    });
  });

  app.post(
    "/api/library",
    { bodyLimit: MAX_LIBRARY_BODY_LIMIT },
    async (request, reply) => {
      if (!(await requireAuth(request, reply, config))) return;
      const parsed = CreateLibraryBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({ error: "File name and contents are required." });
      }

      try {
        const content = decodeBase64Payload(parsed.data.dataBase64);
        const created = await saveLibraryFile({
          db,
          name: parsed.data.name,
          mimeType: parsed.data.mimeType,
          content,
          source: "user",
        });
        return reply.code(201).send({ file: toLibraryFileDto(created, true) });
      } catch (err) {
        request.log.error({ err }, "Failed to save library file");
        return reply.code(400).send({ error: err instanceof Error ? err.message : "Failed to save file." });
      }
    },
  );

  app.get("/api/library/:id/download", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;
    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid file ID" });
    }

    const [row] = await db
      .select()
      .from(schema.libraryFiles)
      .where(eq(schema.libraryFiles.id, params.data.id))
      .limit(1);
    if (!row) {
      return reply.code(404).send({ error: "File not found" });
    }

    reply.header("Content-Type", row.mimeType || "application/octet-stream");
    reply.header("Content-Disposition", `attachment; filename="${row.name.replace(/"/g, "")}"`);
    return reply.send(row.content);
  });

  app.delete("/api/library/:id", async (request, reply) => {
    if (!(await requireAuth(request, reply, config))) return;
    const params = UuidParamSchema.safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid file ID" });
    }
    await db.delete(schema.libraryFiles).where(eq(schema.libraryFiles.id, params.data.id));
    return reply.send({ deleted: true });
  });
}

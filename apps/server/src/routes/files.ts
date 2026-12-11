import type { FastifyInstance } from "fastify";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { MdFileDto } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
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
}

import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array | string }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Buffer): Buffer {
    return Buffer.isBuffer(value) ? value : Buffer.from(value);
  },
  fromDriver(value: Buffer | Uint8Array | string): Buffer {
    if (Buffer.isBuffer(value)) return value;
    if (typeof value === "string") {
      return value.startsWith("\\x") ? Buffer.from(value.slice(2), "hex") : Buffer.from(value, "utf8");
    }
    return Buffer.from(value);
  },
});

export const approvalModeEnum = pgEnum("approval_mode", ["ask_first", "auto"]);
export const messageRoleEnum = pgEnum("message_role", ["user", "assistant"]);
export const runStatusEnum = pgEnum("run_status", [
  "running",
  "paused",
  "awaiting_approval",
  "awaiting_user",
  "completed",
  "stopped",
  "failed",
]);
export const approvalStatusEnum = pgEnum("approval_status", [
  "none",
  "pending",
  "approved",
  "rejected",
]);
export const memorySourceEnum = pgEnum("memory_source", ["user", "agent"]);
export const emailDirectionEnum = pgEnum("email_direction", ["inbound", "outbound"]);
export const libraryFileSourceEnum = pgEnum("library_file_source", ["user", "agent"]);

export const browsers = pgTable("browsers", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const pairingCodes = pgTable("pairing_codes", {
  id: uuid("id").defaultRandom().primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const chats = pgTable("chats", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  browserId: uuid("browser_id").references(() => browsers.id, { onDelete: "set null" }),
  approvalMode: approvalModeEnum("approval_mode").default("ask_first").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    role: messageRoleEnum("role").notNull(),
    content: text("content").notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    estimatedCostUsd: doublePrecision("estimated_cost_usd").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("messages_chat_created_idx").on(table.chatId, table.createdAt)],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    browserId: uuid("browser_id")
      .notNull()
      .references(() => browsers.id, { onDelete: "cascade" }),
    status: runStatusEnum("status").default("running").notNull(),
    maxSteps: integer("max_steps").default(25).notNull(),
    currentStep: integer("current_step").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [index("agent_runs_chat_created_idx").on(table.chatId, table.createdAt)],
);

export const actionSteps = pgTable(
  "action_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    stepIndex: integer("step_index").notNull(),
    toolName: text("tool_name").notNull(),
    argsJson: jsonb("args_json").$type<Record<string, unknown>>().notNull(),
    resultJson: jsonb("result_json").$type<unknown>(),
    screenshotDataUrl: text("screenshot_data_url"),
    requiresApproval: boolean("requires_approval").default(false).notNull(),
    approvalStatus: approvalStatusEnum("approval_status").default("none").notNull(),
    approvalReason: text("approval_reason"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("action_steps_run_created_idx").on(table.runId, table.createdAt)],
);

export const memories = pgTable("memories", {
  id: uuid("id").defaultRandom().primaryKey(),
  content: text("content").notNull(),
  source: memorySourceEnum("source").default("user").notNull(),
  chatId: uuid("chat_id").references(() => chats.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const mdFiles = pgTable("md_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  content: text("content").notNull(),
  inLibrary: boolean("in_library").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const chatAttachments = pgTable("chat_attachments", {
  id: uuid("id").defaultRandom().primaryKey(),
  chatId: uuid("chat_id")
    .notNull()
    .references(() => chats.id, { onDelete: "cascade" }),
  mdFileId: uuid("md_file_id")
    .notNull()
    .references(() => mdFiles.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const emails = pgTable("emails", {
  id: uuid("id").defaultRandom().primaryKey(),
  direction: emailDirectionEnum("direction").notNull(),
  fromAddress: text("from_address").notNull(),
  toAddress: text("to_address").notNull(),
  subject: text("subject").default("").notNull(),
  plainBody: text("plain_body").default("").notNull(),
  htmlBody: text("html_body"),
  messageId: text("message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const libraryFiles = pgTable("library_files", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  content: bytea("content").notNull(),
  extractedText: text("extracted_text"),
  source: libraryFileSourceEnum("source").default("user").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const mailSettings = pgTable("mail_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  smtpHost: text("smtp_host").default("").notNull(),
  smtpPort: integer("smtp_port").default(587).notNull(),
  smtpSecure: boolean("smtp_secure").default(false).notNull(),
  smtpUser: text("smtp_user").default("").notNull(),
  smtpPassEncrypted: text("smtp_pass_encrypted").default("").notNull(),
  imapHost: text("imap_host").default("").notNull(),
  imapPort: integer("imap_port").default(993).notNull(),
  imapSecure: boolean("imap_secure").default(true).notNull(),
  imapUser: text("imap_user").default("").notNull(),
  imapPassEncrypted: text("imap_pass_encrypted").default("").notNull(),
  fromName: text("from_name").default("").notNull(),
  fromEmail: text("from_email").default("").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const scheduledTasks = pgTable("scheduled_tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  prompt: text("prompt").notNull(),
  browserId: uuid("browser_id").references(() => browsers.id, { onDelete: "set null" }),
  browserMode: text("browser_mode").default("all").notNull(),
  intervalMinutes: integer("interval_minutes").default(60).notNull(),
  enabled: boolean("enabled").default(true).notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  nextRunAt: timestamp("next_run_at", { withTimezone: true }).defaultNow().notNull(),
  lastChatId: uuid("last_chat_id").references(() => chats.id, { onDelete: "set null" }),
  lastStatus: text("last_status"),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

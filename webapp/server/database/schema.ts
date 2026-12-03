/* eslint-disable */
/** auto generated, do not edit */
import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, uniqueIndex, uuid, varchar, customType } from "drizzle-orm/pg-core"

export const customTimestamptz = customType<{
  data: Date;
  driverData: string;
  config: { precision?: number };
}>({
  dataType(config) {
    const precision = typeof config?.precision !== 'undefined'
      ? ` (${config.precision})`
      : '';
    return `timestamptz${precision}`;
  },
  toDriver(value: Date | string | number) {
    if (value == null) return value as any;
    if (typeof value === 'number') return new Date(value).toISOString();
    if (typeof value === 'string') return value;
    if (value instanceof Date) return value.toISOString();
    throw new Error('Invalid timestamp value');
  },
  fromDriver(value: string | Date): Date {
    if (value instanceof Date) return value;
    return new Date(value);
  },
});

export const userProfile = customType<{
  data: string;
  driverData: string;
}>({
  dataType() {
    return 'user_profile';
  },
  toDriver(value: string) {
    return sql`ROW(${value})::user_profile`;
  },
  fromDriver(value: string) {
    const [userId] = value.slice(1, -1).split(',');
    return userId.trim();
  },
});

export type FileAttachment = {
  bucket_id: string;
  file_path: string;
};

export const fileAttachment = customType<{
  data: FileAttachment;
  driverData: string;
}>({
  dataType() {
    return 'file_attachment';
  },
  toDriver(value: FileAttachment) {
    return sql`ROW(${value.bucket_id},${value.file_path})::file_attachment`;
  },
  fromDriver(value: string): FileAttachment {
    const [bucketId, filePath] = value.slice(1, -1).split(',');
    return { bucket_id: bucketId.trim(), file_path: filePath.trim() };
  },
});

export function escapeLiteral(str: string): string {
  return "'" + str.replace(/'/g, "''") + "'";
}

export const userProfileArray = customType<{
  data: string[];
  driverData: string;
}>({
  dataType() {
    return 'user_profile[]';
  },
  toDriver(value: string[]) {
    if (!value || value.length === 0) {
      return sql`'{}'::user_profile[]`;
    }
    const elements = value.map(id => `ROW(${escapeLiteral(id)})::user_profile`).join(',');
    return sql.raw(`ARRAY[${elements}]::user_profile[]`);
  },
  fromDriver(value: string): string[] {
    if (!value || value === '{}') return [];
    const inner = value.slice(1, -1);
    const matches = inner.match(/\([^)]*\)/g) || [];
    return matches.map(m => m.slice(1, -1).split(',')[0].trim());
  },
});

export const fileAttachmentArray = customType<{
  data: FileAttachment[];
  driverData: string;
}>({
  dataType() {
    return 'file_attachment[]';
  },
  toDriver(value: FileAttachment[]) {
    if (!value || value.length === 0) {
      return sql`'{}'::file_attachment[]`;
    }
    const elements = value.map(f =>
      `ROW(${escapeLiteral(f.bucket_id)},${escapeLiteral(f.file_path)})::file_attachment`
    ).join(',');
    return sql.raw(`ARRAY[${elements}]::file_attachment[]`);
  },
  fromDriver(value: string): FileAttachment[] {
    if (!value || value === '{}') return [];
    const inner = value.slice(1, -1);
    const matches = inner.match(/\([^)]*\)/g) || [];
    return matches.map(m => {
      const [bucketId, filePath] = m.slice(1, -1).split(',');
      return { bucket_id: bucketId.trim(), file_path: filePath.trim() };
    });
  },
});

export const radarTopicLog = pgTable("radar_topic_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  logKey: varchar("log_key", { length: 120 }).notNull().unique(),
  topicId: uuid("topic_id").notNull(),
  logDate: varchar("log_date", { length: 16 }).notNull(),
  content: text("content").notNull(),
  sourceType: varchar("source_type", { length: 32 }).notNull().default('manual'),
  sourceLabel: varchar("source_label", { length: 160 }).notNull(),
  sourceUrl: text("source_url").notNull(),
  sourceContext: text("source_context").notNull(),
  sourceImages: text("source_images").notNull().default('[]'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
}, (table) => [
  uniqueIndex("radar_topic_log_log_key_key").on(table.logKey),
  uniqueIndex("uk_radar_topic_log_key").on(table.logKey),
  index("idx_radar_topic_log_topic_date").on(table.topicId, table.logDate),
]);

export const radarTopic = pgTable("radar_topic", {
  id: uuid("id").primaryKey().defaultRandom(),
  topicKey: varchar("topic_key", { length: 120 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  category: varchar("category", { length: 64 }).notNull().default('版本迭代'),
  status: varchar("status", { length: 32 }).notNull().default('active'),
  summary: text("summary").notNull(),
  owners: varchar("owners", { length: 200 }).notNull(),
  lastActivityDate: varchar("last_activity_date", { length: 16 }).notNull(),
  leadOwner: varchar("lead_owner", { length: 120 }),
  contactsJson: text("contacts_json"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
}, (table) => [
  uniqueIndex("radar_topic_topic_key_key").on(table.topicKey),
  uniqueIndex("uk_radar_topic_key").on(table.topicKey),
  index("idx_radar_topic_status").on(table.status),
]);

export const radarMeta = pgTable("radar_meta", {
  id: uuid("id").primaryKey().defaultRandom(),
  metaKey: varchar("meta_key", { length: 64 }).notNull().unique(),
  lastRunDisplay: varchar("last_run_display", { length: 64 }).notNull(),
  windowLabel: varchar("window_label", { length: 120 }).notNull(),
  coreGroupsJson: text("core_groups_json").notNull().default('[]'),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
}, (table) => [
  uniqueIndex("uk_radar_meta_key").on(table.metaKey),
]);

export const radarItem = pgTable("radar_item", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemKey: varchar("item_key", { length: 120 }).notNull().unique(),
  section: varchar("section", { length: 32 }).notNull().default('todo'),
  title: text("title").notNull(),
  category: varchar("category", { length: 64 }).notNull().default('日常协作'),
  subTag: varchar("sub_tag", { length: 64 }).notNull().default('常规'),
  priority: varchar("priority", { length: 16 }).notNull().default('medium'),
  dueDate: varchar("due_date", { length: 32 }).notNull().default('待定'),
  prepare: text("prepare").notNull(),
  askWho: text("ask_who").notNull(),
  isSelfPromise: boolean("is_self_promise").notNull().default(false),
  sourceLabel: varchar("source_label", { length: 160 }).notNull(),
  sourceUrl: text("source_url").notNull(),
  done: boolean("done").notNull().default(false),
  createdDate: varchar("created_date", { length: 16 }).notNull(),
  sourceContext: text("source_context"),
  sourceImages: text("source_images").default('[]'),
  topicId: uuid("topic_id"),
  onHold: boolean("on_hold"),
  // System field: Creation time (auto-filled, do not modify)
  createdAt: customTimestamptz("_created_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Creator (auto-filled, do not modify)
  createdBy: userProfile("_created_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
  // System field: Update time (auto-filled, do not modify)
  updatedAt: customTimestamptz("_updated_at", { precision: 3 }).notNull().default(sql`CURRENT_TIMESTAMP`),
  // System field: Updater (auto-filled, do not modify)
  updatedBy: userProfile("_updated_by").default(sql`CASE
    WHEN (current_setting('app.user_id'::text, true) = ''::text) THEN NULL`),
}, (table) => [
  uniqueIndex("uk_radar_item_key").on(table.itemKey),
  index("idx_radar_item_section").on(table.section),
  index("idx_radar_item_topic_id").on(table.topicId),
]);

// table aliases
export const radarItemTable = radarItem;
export const radarMetaTable = radarMeta;
export const radarTopicTable = radarTopic;
export const radarTopicLogTable = radarTopicLog;

-- Offwork Radar PostgreSQL schema initialization
-- Compatible with Miaoda / Spark PostgreSQL (includes audit columns and RLS).
-- If deploying to plain PostgreSQL without user_profile custom type, remove
-- the `_created_by`, `_updated_by` columns and `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` / `CREATE POLICY` blocks.

CREATE TABLE IF NOT EXISTS radar_meta (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meta_key varchar(64) NOT NULL UNIQUE,
  last_run_display varchar(64) NOT NULL DEFAULT '',
  window_label varchar(120) NOT NULL DEFAULT '',
  core_groups_json text NOT NULL DEFAULT '[]',
  _created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  ),
  _updated_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_radar_meta_key ON radar_meta(meta_key);

ALTER TABLE radar_meta ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON radar_meta
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON radar_meta
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON radar_meta
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE TABLE IF NOT EXISTS radar_topic (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic_key varchar(120) NOT NULL UNIQUE,
  name varchar(120) NOT NULL,
  category varchar(64) NOT NULL DEFAULT '版本迭代',
  status varchar(32) NOT NULL DEFAULT 'active',
  summary text NOT NULL DEFAULT '',
  owners varchar(200) NOT NULL DEFAULT '',
  lead_owner varchar(120),
  contacts_json text,
  last_activity_date varchar(16) NOT NULL DEFAULT '',
  _created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  ),
  _updated_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_radar_topic_key ON radar_topic(topic_key);
CREATE INDEX IF NOT EXISTS idx_radar_topic_status ON radar_topic(status);

ALTER TABLE radar_topic ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON radar_topic
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON radar_topic
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON radar_topic
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE TABLE IF NOT EXISTS radar_topic_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  log_key varchar(120) NOT NULL UNIQUE,
  topic_id uuid NOT NULL,
  log_date varchar(16) NOT NULL,
  content text NOT NULL,
  source_type varchar(32) NOT NULL DEFAULT 'manual',
  source_label varchar(160) NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  source_context text NOT NULL DEFAULT '',
  source_images text NOT NULL DEFAULT '[]',
  _created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  ),
  _updated_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_radar_topic_log_key ON radar_topic_log(log_key);
CREATE INDEX IF NOT EXISTS idx_radar_topic_log_topic_date ON radar_topic_log(topic_id, log_date);

ALTER TABLE radar_topic_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON radar_topic_log
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON radar_topic_log
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON radar_topic_log
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE TABLE IF NOT EXISTS radar_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_key varchar(120) NOT NULL UNIQUE,
  section varchar(32) NOT NULL DEFAULT 'todo',
  title text NOT NULL,
  category varchar(64) NOT NULL DEFAULT '日常协作',
  sub_tag varchar(64) NOT NULL DEFAULT '常规',
  priority varchar(16) NOT NULL DEFAULT 'medium',
  due_date varchar(32) NOT NULL DEFAULT '待定',
  prepare text NOT NULL DEFAULT '',
  ask_who text NOT NULL DEFAULT '',
  is_self_promise boolean NOT NULL DEFAULT false,
  source_label varchar(160) NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  done boolean NOT NULL DEFAULT false,
  on_hold boolean DEFAULT false,
  created_date varchar(16) NOT NULL DEFAULT '',
  source_context text,
  source_images text DEFAULT '[]',
  topic_id uuid,
  _created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  ),
  _updated_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by user_profile DEFAULT (
    CASE
      WHEN current_setting('app.user_id', TRUE) = '' THEN NULL
      ELSE concat('(', current_setting('app.user_id', TRUE), ')')::user_profile
    END
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_radar_item_key ON radar_item(item_key);
CREATE INDEX IF NOT EXISTS idx_radar_item_section ON radar_item(section);
CREATE INDEX IF NOT EXISTS idx_radar_item_topic_id ON radar_item(topic_id);

ALTER TABLE radar_item ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON radar_item
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON radar_item
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON radar_item
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const migrationPath = path.join(root, 'supabase', 'migrations', '011_image_board_layouts.sql');
const schemaPath = path.join(root, 'schema.sql');

function normalizedSql(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\s+/g, ' ').toLowerCase();
}

function assertLayoutContract(sql, source) {
  assert.match(sql, /create table if not exists (?:public\.)?image_board_layouts/, `${source} creates the layout table`);
  assert.match(sql, /file_id uuid primary key references (?:public\.)?files\s*\(id\) on delete cascade/, `${source} cascades layouts with files`);
  assert.match(sql, /check\s*\(width > 0\)/, `${source} rejects non-positive widths`);
  assert.match(sql, /check\s*\(height > 0\)/, `${source} rejects non-positive heights`);
  assert.match(sql, /alter table (?:public\.)?image_board_layouts enable row level security/, `${source} enables RLS`);

  for (const action of ['select', 'insert', 'update', 'delete']) {
    assert.match(sql, new RegExp(`create policy[^;]+on (?:public\\.)?image_board_layouts[^;]+for ${action}[^;]+auth\\.uid\\(\\)`), `${source} protects ${action}`);
  }

  const insertPolicy = sql.match(/create policy[^;]+on (?:public\.)?image_board_layouts[^;]+for insert[^;]+;/)?.[0] || '';
  const updatePolicy = sql.match(/create policy[^;]+on (?:public\.)?image_board_layouts[^;]+for update[^;]+;/)?.[0] || '';
  assert.match(insertPolicy, /public\.is_file_owner\s*\(file_id\)/, `${source} verifies ownership on insert`);
  assert.match(updatePolicy, /public\.is_file_owner\s*\(file_id\)/, `${source} verifies ownership on update`);
}

test('migration defines secure per-user image board layouts', () => {
  assert.equal(fs.existsSync(migrationPath), true, 'migration 011 should exist');
  assertLayoutContract(normalizedSql(migrationPath), 'migration 011');
});

test('full schema mirrors the image board layout contract', () => {
  assertLayoutContract(normalizedSql(schemaPath), 'schema.sql');
});

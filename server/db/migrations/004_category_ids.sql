-- migrate: foreign_keys=off
-- Category ids are never reused. Rule split templates (rules.split_json) refer to categories by id without a
-- foreign key; with a plain INTEGER PRIMARY KEY SQLite hands the highest deleted id to the next new category, so a
-- template line of a deleted category would silently book money in an unrelated new one. AUTOINCREMENT needs a
-- table rebuild (SQLite's documented procedure: foreign keys off around the migration, see migrate() in db.ts;
-- the other tables' REFERENCES categories(id) then point to the rebuilt table, and the ids stay the same).

CREATE TABLE categories_new (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   INTEGER NOT NULL REFERENCES category_groups(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#8a8f98',
  icon       TEXT,
  is_hidden  INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  note       TEXT,
  UNIQUE (group_id, name)
) STRICT;

INSERT INTO categories_new (id, group_id, name, color, icon, is_hidden, sort_order, note)
  SELECT id, group_id, name, color, icon, is_hidden, sort_order, note FROM categories;

DROP TABLE categories;
ALTER TABLE categories_new RENAME TO categories;

-- New ids start above every id in use, including ids that split templates still mention for a category that was
-- deleted before this migration (those lines count as uncategorised and must never point to a new category).
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'categories', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'categories');
UPDATE sqlite_sequence SET seq = MAX(
  seq,
  COALESCE((SELECT MAX(id) FROM categories), 0),
  COALESCE((
    SELECT MAX(CAST(json_extract(j.value, '$.categoryId') AS INTEGER))
      FROM rules r, json_each(CASE WHEN json_valid(r.split_json) AND json_type(r.split_json) = 'array' THEN r.split_json ELSE '[]' END) j
     WHERE j.type = 'object' AND json_type(j.value, '$.categoryId') = 'integer'
  ), 0)
) WHERE name = 'categories';

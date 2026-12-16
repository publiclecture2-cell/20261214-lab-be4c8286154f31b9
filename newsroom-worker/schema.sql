CREATE TABLE IF NOT EXISTS editor_project (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  document TEXT NOT NULL
);

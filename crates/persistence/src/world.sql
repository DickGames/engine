CREATE TABLE IF NOT EXISTS mauri_worlds (
    world TEXT NOT NULL PRIMARY KEY,
    revision INTEGER NOT NULL,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mauri_world_receipts (
    world TEXT NOT NULL,
    request TEXT NOT NULL,
    expected INTEGER NOT NULL,
    body TEXT NOT NULL,
    revision INTEGER NOT NULL,
    PRIMARY KEY (world, request)
);

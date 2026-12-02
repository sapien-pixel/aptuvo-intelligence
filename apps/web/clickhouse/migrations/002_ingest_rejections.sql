CREATE TABLE IF NOT EXISTS ingest_rejections
(
    project_id String,
    at DateTime64(3, 'UTC') DEFAULT now64(3),
    reason String,
    count UInt32
)
ENGINE = MergeTree
ORDER BY (project_id, at)

CREATE TABLE IF NOT EXISTS session_intents
(
    project_id String,
    first_event_id String,
    session_id String,
    intent_id String,
    goal String,
    confidence Float32,
    provisional UInt8,
    last_event_ms Int64,
    classified_at DateTime64(3, 'UTC'),
    model String
)
ENGINE = ReplacingMergeTree(classified_at)
ORDER BY (project_id, first_event_id)

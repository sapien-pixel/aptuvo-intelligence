CREATE TABLE IF NOT EXISTS events
(
    project_id String,
    schema_version UInt8,
    received_at DateTime64(3, 'UTC'),
    event_id UUID,
    timestamp DateTime64(3, 'UTC'),
    type LowCardinality(String),
    transport_session_id Nullable(String),
    user_id Nullable(String),
    anonymous_id String,
    client LowCardinality(String),
    client_name String,
    client_version String,
    sdk_version String,
    is_synthetic Bool,
    tool_name String DEFAULT '',
    args String DEFAULT '',
    intent_hint Nullable(String),
    duration_ms UInt32 DEFAULT 0,
    is_error Bool DEFAULT false,
    error_message Nullable(String),
    result_size UInt32 DEFAULT 0,
    name String DEFAULT '',
    widget_id String DEFAULT '',
    action Nullable(String),
    properties String DEFAULT '{}',
    traits String DEFAULT '{}'
)
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(timestamp)
ORDER BY (project_id, timestamp, event_id)

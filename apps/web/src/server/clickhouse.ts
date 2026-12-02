import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { config } from "./config";

let client: ClickHouseClient | undefined;

export function getClickHouse(): ClickHouseClient {
  const c = config();
  client ??= createClient({
    url: c.clickhouseUrl,
    username: c.clickhouseUser,
    password: c.clickhousePassword,
    database: c.clickhouseDb,
    request_timeout: 10_000,
    clickhouse_settings: {
      async_insert: 1,
      wait_for_async_insert: 1,
      // The default (direct,parallel_hash,hash) picks parallel_hash, which costs ~25 MiB per
      // JOIN however few rows there are. SESSIONS_CTE has several joins and analytics queries
      // inline it repeatedly (~330 MiB per query); concurrent reads then hit the server memory
      // limit. Our join right sides are small per-project aggregates, so plain hash is enough.
      join_algorithm: "hash",
    },
  });
  return client;
}

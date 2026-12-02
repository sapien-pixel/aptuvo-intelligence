import { getClickHouse } from "../src/server/clickhouse";
import { migrateClickHouse } from "../src/server/clickhouse-migrate";

await migrateClickHouse();
await getClickHouse().close();
console.log("ClickHouse migrations applied");

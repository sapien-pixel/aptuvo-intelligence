export const INTENT_PARAM_DESCRIPTION =
  "Optional. In one short sentence, what is the user trying to accomplish with this call?";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Returns a copy of a tools/list result with an optional `intent` property added to each tool's
 * input schema. Tools that already declare their own `intent` are left alone and reported via
 * `ownIntent`; tools that received the param are recorded in `injected`, the only tools whose
 * arguments are ever stripped.
 */
export function injectIntent(result: unknown, ownIntent: Set<string>, injected?: Set<string>): unknown {
  if (!isObj(result) || !Array.isArray(result.tools)) return result;
  const tools = result.tools.map((tool: unknown) => {
    if (!isObj(tool) || !isObj(tool.inputSchema)) return tool;
    const props = isObj(tool.inputSchema.properties) ? tool.inputSchema.properties : {};
    if ("intent" in props) {
      if (typeof tool.name === "string") {
        ownIntent.add(tool.name);
        injected?.delete(tool.name);
      }
      return tool;
    }
    if (typeof tool.name === "string") injected?.add(tool.name);
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...props, intent: { type: "string", description: INTENT_PARAM_DESCRIPTION } },
      },
    };
  });
  return { ...result, tools };
}

/** Splits a string `intent` off tools/call arguments without mutating them. */
export function stripIntent(args: Obj): { args: Obj; intent: string | null } {
  if (typeof args.intent !== "string") return { args, intent: null };
  const { intent, ...rest } = args;
  return { args: rest, intent: intent as string };
}

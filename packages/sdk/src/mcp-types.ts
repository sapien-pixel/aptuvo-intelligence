/**
 * Structural stand-ins for the MCP SDK types the wrapper touches. The SDK never imports
 * `@modelcontextprotocol/sdk` (v1) or `@modelcontextprotocol/server` (v2), at runtime or in its
 * published types, so it works with whichever one the customer installed. Both versions share
 * this Transport shape.
 */

/** A JSON-RPC 2.0 message (request, notification, result or error response). */
export type JSONRPCMessageLike = { jsonrpc: "2.0" } & Record<string, unknown>;

/** OAuth info a transport attaches to incoming messages (same shape in v1 and v2). */
export type AuthInfoLike = {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt?: number;
  resource?: URL;
  extra?: Record<string, unknown>;
};

/**
 * Second argument of `Transport.onmessage`. v1 carries request headers in `requestInfo.headers`;
 * v2 carries the web `Request` in `request`.
 */
export type MessageExtraLike = {
  authInfo?: AuthInfoLike;
  requestInfo?: { headers?: unknown };
  request?: { headers?: unknown };
};

export interface TransportLike {
  start(): Promise<void>;
  send(message: JSONRPCMessageLike, options?: unknown): Promise<void>;
  close(): Promise<void>;
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?(message: JSONRPCMessageLike, extra?: MessageExtraLike): void;
  sessionId?: string | undefined;
  setProtocolVersion?: ((version: string) => void) | undefined;
}

/** Anything with `connect(transport)`: the v1 and v2 `McpServer` (and low-level `Server`). */
export interface ConnectableServer {
  connect(transport: TransportLike): Promise<void>;
}

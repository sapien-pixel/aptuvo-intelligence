import { createAuthClient } from "better-auth/client";
import { magicLinkClient } from "better-auth/client/plugins";

// Same-origin: the client talks to /api/auth on whatever host served the page.
export const authClient = createAuthClient({ plugins: [magicLinkClient()] });

import { attach, init, trackAction } from "./index.js";

(globalThis as unknown as { Tributary: unknown }).Tributary = { init, attach, trackAction };

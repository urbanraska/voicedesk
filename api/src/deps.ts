import type { PrismaClient } from "./db";
import { Config } from "./config";
import { Store } from "./store";
import { VoiceClient } from "./services/voiceClient";

export interface AppDeps {
  cfg: Config;
  prisma: PrismaClient;
  store: Store;
  voice: VoiceClient;
  /** Injectable for tests; defaults to the global fetch. */
  fetchFn?: typeof fetch;
}

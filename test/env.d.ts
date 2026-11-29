import type { D1Migration } from 'cloudflare:test';
import type { Env as HarambeeEnv } from '../worker/env';

declare global {
  namespace Cloudflare {
    interface Env extends HarambeeEnv {
      TEST_MIGRATIONS: D1Migration[];
      TEST_SEED: string;
    }
  }
}

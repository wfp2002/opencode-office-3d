import type { ProviderAdapter } from '../types.ts';
import { normalizeOpenCode } from './normalize.ts';

export { OPENCODE_EVENT_MAP, normalizeOpenCode } from './normalize.ts';

/** OpenCode adapter: hook events posted by integrations/opencode/plugin.ts. */
export const opencodeAdapter: ProviderAdapter = {
  id: 'opencode',
  displayName: 'OpenCode',
  implemented: true,
  normalize: normalizeOpenCode,
};
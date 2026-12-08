/** Registry assembled with every built-in adapter, in selection order. */
import { AdapterRegistry } from './adapter-registry';
import { googleFormsAdapter } from './google-forms';
import { microsoftFormsAdapter } from './microsoft-forms';
import { genericAdapter } from './generic';
import { PLATFORM_PRIORITY } from './adapter-registry';

export { AdapterRegistry, PLATFORM_CONFIDENCE_THRESHOLD, PLATFORM_PRIORITY } from './adapter-registry';
export type { AdapterRegistration, FormAdapter } from './adapter-interface';

const GENERIC_PRIORITY = 10;

export function createDefaultRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register({ adapter: googleFormsAdapter, priority: PLATFORM_PRIORITY });
  registry.register({ adapter: microsoftFormsAdapter, priority: PLATFORM_PRIORITY });
  registry.register({ adapter: genericAdapter, priority: GENERIC_PRIORITY });
  return registry;
}

import { fileURLToPath } from 'node:url';

export const workspaceAlias = {
  '@iom/inventory': fileURLToPath(new URL('./packages/inventory/src/index.ts', import.meta.url)),
};

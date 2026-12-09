import { defineConfig } from 'vitest/config';
import { workspaceAlias } from './vitest.shared.mts';

export default defineConfig({
  resolve: { alias: workspaceAlias },
});

import { defineConfig } from "vitest/config";

// Les tests du Worker. Le serveur vocal (voix/) a les siens, lancés avec node --test.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });

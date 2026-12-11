// Resolves the web app's `@/…` alias and extensionless TypeScript imports so a node:test can import the real
// presentation modules of apps/web (type annotations are stripped by Node itself).
import { register } from "node:module";
register(new URL("./webAliasHooks.mjs", import.meta.url));

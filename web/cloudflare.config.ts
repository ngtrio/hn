import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "hn",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    observability: {
      enabled: true,
    },
    domains: ["hn.ngtrio.com"],
    env: {
      SITE_URL: bindings.text("https://hn.ngtrio.com"),
      GITHUB_REPO: bindings.text("ngtrio/hn"),
      GITHUB_WORKFLOW: bindings.text("sync-hn.yml"),
      GITHUB_REF: bindings.text("main"),
      INGEST_API_TOKEN: bindings.secret(),
      ADMIN_TOKEN: bindings.secret(),
      DB: bindings.d1({
        name: "hn",
        id: "db6e3e3c-b9dc-4fec-9a59-f81912f7046f",
      }),
    },
  },
});

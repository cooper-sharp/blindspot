import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * Dev only: lets the running site save the research-profile responses it has cached as the
 * offline sample used by ?mock=1. POST {profile, responses} to /__record-fixture.
 */
function recordFixture(): Plugin {
  return {
    name: "blindspot-record-fixture",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__record-fixture", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end();
          return;
        }
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
          if (body.length > 5_000_000) req.destroy();
        });
        req.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            if (!parsed.profile || !parsed.responses || body.includes("api_key")) throw new Error("expected {profile, responses} without keys");
            writeFileSync(fileURLToPath(new URL("./fixtures/openalex-mock.json", import.meta.url)), JSON.stringify(parsed));
            res.end("saved");
          } catch (e) {
            res.statusCode = 400;
            res.end(String(e));
          }
        });
      });
    },
  };
}

// Relative base so the build works at https://<user>.github.io/<repo>/ or any other path.
export default defineConfig({
  base: "./",
  plugins: [recordFixture()],
  build: { target: "es2020", chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
});

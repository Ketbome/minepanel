// Match the static directories copied beside the standalone server by frontend/Dockerfile.
import { cpSync } from "node:fs";

cpSync(".next/static", ".next/standalone/frontend/.next/static", { recursive: true });
cpSync("public", ".next/standalone/frontend/public", { recursive: true });
await import("../../.next/standalone/frontend/server.js");

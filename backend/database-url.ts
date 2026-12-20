import { existsSync, readFileSync } from "node:fs"
import { parseEnv } from "node:util"

const file = new URL("./.env", import.meta.url)
const settings = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {}

// The backend and Prisma CLI read the same file from any working directory.
export function backendEnv(key: string): string | undefined {
  return process.env[key] ?? settings[key]
}

export function databaseUrl() {
  return backendEnv("DATABASE_URL")
}

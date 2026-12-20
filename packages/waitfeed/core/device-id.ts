import { randomUUID } from "node:crypto"
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

async function readId(path: string) {
  const id = (await readFile(path, "utf8")).trim()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    throw new Error("Invalid WaitFeed device ID")
  }
  return id
}

export async function deviceId(dir = join(homedir(), ".config", "waitfeed")): Promise<string> {
  const path = join(dir, "device-id")
  try {
    return await readId(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }

  await mkdir(dir, { recursive: true })
  // Link a complete file in one step. Only the first starter wins.
  const tmp = path + "." + randomUUID() + ".tmp"
  await writeFile(tmp, randomUUID(), { flag: "wx", mode: 0o600 })
  try {
    await link(tmp, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  } finally {
    await unlink(tmp)
  }
  return readId(path)
}

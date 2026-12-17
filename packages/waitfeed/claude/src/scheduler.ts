import { homedir } from "node:os"
import { startScheduler } from "../../core/scheduler"

startScheduler("claude", homedir())

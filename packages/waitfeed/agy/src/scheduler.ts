import { homedir } from "node:os"
import { startScheduler } from "../../core/scheduler"

startScheduler("agy", homedir())

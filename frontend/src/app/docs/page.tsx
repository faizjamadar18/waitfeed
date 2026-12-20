import type { Metadata } from "next";
import { DocsLayout } from "@/components/docs/DocsLayout";

export const metadata: Metadata = {
  title: "WaitFeed Documentation — A News Ticker for AI Coding Agents",
  description:
    "Set up WaitFeed on Node.js 26 LTS for Claude Code, Codex CLI, OpenCode, and Antigravity. Choose from four built-in direct sources plus opt-in TechCrunch and The Verge, with shared local state across your terminals.",
};

export default function DocsPage() {
  return <DocsLayout />;
}

"use client";

import { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import Image from "next/image";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { RELACE_EASE, relaceViewport } from "@/lib/motion";

interface AgentTab {
  id: string;
  name: string;
  description: string;
  figLabel: string;
  windowTitle: string;
  statusLeft: string;
  statusRight: string;
}

// The terminal preview is laid out once at its desktop footprint (464 × 408)
// and scaled by the measured column width, so width and height always shrink in
// the same proportion instead of the frame going portrait on tablets.
const TERMINAL_DESIGN_WIDTH = 464;
const TERMINAL_DESIGN_HEIGHT = 408;

const TABS: AgentTab[] = [
  {
    id: "claude",
    name: "Claude Code",
    description:
      "Native StatusLine footer below your prompt while Claude works, plus /feed reader and Ctrl+N toggle.",
    figLabel: "FIG. 001 · CLAUDE CODE INTEGRATION",
    windowTitle: "claude · ~/projects/waitfeed",
    statusLeft: "Claude Opus 5.5 · $0.04",
    statusRight: "82% context",
  },
  {
    id: "codex",
    name: "Codex",
    description:
      "Custom MCP statusline footer surfacing shared engineering stories while Codex reasons and edits.",
    figLabel: "FIG. 002 · CODEX CLI STATUSLINE",
    windowTitle: "codex · ~/projects/waitfeed",
    statusLeft: "GPT-6.3 Astra · max",
    statusRight: "84% context left",
  },
  {
    id: "opencode",
    name: "OpenCode",
    description:
      "A live ticker above your prompt, plus /feed to catch up on anything you missed.",
    figLabel: "FIG. 003 · OPENCODE COMPOSER",
    windowTitle: "opencode · ~/projects/waitfeed",
    statusLeft: "OpenTUI Solid v2.4",
    statusRight: "53 tests passed",
  },
  {
    id: "agy",
    name: "Antigravity",
    description:
      "Native statusline integration delivering high-signal briefs directly inside your agent loop.",
    figLabel: "FIG. 004 · ANTIGRAVITY STATUSLINE",
    windowTitle: "antigravity · ~/projects/waitfeed",
    statusLeft: "? for shortcuts",
    statusRight: "Gemini Argon 4 · high",
  },
];

// Indicator stops align with the 4-tab rail (top dot at 14px, bottom dot at 236px, 64px bar).
const INDICATOR_TOP = ["14px", "67px", "120px", "172px"] as const;
const CLICK_SCROLL_TARGETS = [0.05, 0.37, 0.62, 0.9] as const;

// Shared Motion Timing & Easing Constants (1 frame = 33.33ms; 17 frames = 567ms total)
const T = {
  // Right panel crossfade: incoming content layer, FIG header label, and statusbar caption
  panelIn: {
    delay: 0.133,
    duration: 0.434,
    ease: [0.25, 0.2, 0.85, 1] as const,
  },
  // Right panel crossfade: outgoing content layer, FIG header label, and statusbar caption
  panelOut: {
    delay: 0.090,
    duration: 0.300,
    ease: [0.3, 0.85, 0.1, 0.9] as const,
  },
  // Left rail active yellow indicator: glides smoothly from old position to new position
  rail: {
    delay: 0,
    duration: 0.567,
    ease: [0.6, 0, 0.05, 1] as const,
  },
  // Rail active dot (end-caps): turns active color early by +6f
  dot: {
    duration: 0.2,
    ease: [0.6, 0, 0.05, 1] as const,
  },
  // Accordion descriptions: collapse outgoing and expand incoming
  descOut: {
    delay: 0.033,
    duration: 0.300,
    ease: [0.4, 0, 0.2, 1] as const,
  },
  descIn: {
    delay: 0.120,
    duration: 0.447,
    ease: [0.25, 0.2, 0.85, 1] as const,
  },
};

const AGY_PIXELS = [
  { r: 0, c: 5, color: "#F2922E" }, { r: 0, c: 6, color: "#F07236" },
  { r: 1, c: 4, color: "#DBB131" }, { r: 1, c: 5, color: "#F6912E" }, { r: 1, c: 6, color: "#F37337" }, { r: 1, c: 7, color: "#F0583B" },
  { r: 2, c: 3, color: "#9EC345" }, { r: 2, c: 4, color: "#B5B43E" }, { r: 2, c: 5, color: "#E2993D" }, { r: 2, c: 6, color: "#F67A34" }, { r: 2, c: 7, color: "#F86A35" }, { r: 2, c: 8, color: "#EF5442" },
  { r: 3, c: 3, color: "#86C64E" }, { r: 3, c: 4, color: "#75B45E" }, { r: 3, c: 5, color: "#CC954D" }, { r: 3, c: 6, color: "#EF7947" }, { r: 3, c: 7, color: "#E16652" }, { r: 3, c: 8, color: "#E14F59" },
  { r: 4, c: 2, color: "#7CC251" }, { r: 4, c: 3, color: "#71C25C" }, { r: 4, c: 4, color: "#5CA98F" }, { r: 4, c: 5, color: "#5C91B3" }, { r: 4, c: 6, color: "#8373B0" }, { r: 4, c: 7, color: "#746FC3" }, { r: 4, c: 8, color: "#995DA8" }, { r: 4, c: 9, color: "#9C5B97" },
  { r: 5, c: 2, color: "#80C654" }, { r: 5, c: 3, color: "#54B881" }, { r: 5, c: 4, color: "#4097DE" }, { r: 5, c: 7, color: "#4A7EE4" }, { r: 5, c: 8, color: "#706ECE" }, { r: 5, c: 9, color: "#8F64B4" },
  { r: 6, c: 2, color: "#61C37D" }, { r: 6, c: 3, color: "#43AEAB" }, { r: 6, c: 8, color: "#4A80EA" }, { r: 6, c: 9, color: "#6C73D8" },
  { r: 7, c: 1, color: "#6DC694" }, { r: 7, c: 2, color: "#62BAD5" }, { r: 7, c: 3, color: "#47A8DC" }, { r: 7, c: 8, color: "#3D89FB" }, { r: 7, c: 9, color: "#4A81F0" }, { r: 7, c: 10, color: "#6579E1" },
  { r: 8, c: 1, color: "#6BC7A3" }, { r: 8, c: 2, color: "#64B6F6" }, { r: 8, c: 9, color: "#3886FB" }, { r: 8, c: 10, color: "#4881F4" },
  { r: 9, c: 0, color: "#67B9F4" }, { r: 9, c: 1, color: "#64B6F6" }, { r: 9, c: 10, color: "#3883F9" }, { r: 9, c: 11, color: "#3D85FC" },
];

const CLAUDE_ASCII = [
  " ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗",
  "██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝",
  "██║     ██║     ███████║██║   ██║██║  ██║█████╗  ",
  "██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝  ",
  "╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗",
  " ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝",
  " ██████╗  ██████╗  ██████╗  ███████╗             ",
  "██╔════╝ ██╔═══██╗ ██╔══██╗ ██╔════╝             ",
  "██║      ██║   ██║ ██║  ██║ █████╗               ",
  "██║      ██║   ██║ ██║  ██║ ██╔══╝               ",
  "╚██████╗ ╚██████╔╝ ██████╔╝ ███████╗             ",
  " ╚═════╝  ╚═════╝  ╚═════╝  ╚══════╝             ",
];

// Official Codex CLI Braille Blossom logo extracted from Codex terminal output (32 × 17 cells).
const CODEX_PALETTE = [
  "#949494",
  "#819494",
  "#949481",
  "#94946E",
  "#946E3E",
  "#568194",
  "#396A94",
] as const;

const CODEX_BLOSSOM_CELLS: readonly [number, number, number, number][] = [
  [0,11,192,0], [0,12,228,0], [0,13,228,1], [0,14,228,1], [0,15,192,1], [0,16,192,1], [1,8,224,0], [1,9,246,0], [1,10,255,0], [1,11,255,0], [1,12,255,0], [1,13,255,1],
  [1,14,255,1], [1,15,255,1], [1,16,255,1], [1,17,255,0], [1,18,230,0], [1,19,228,0], [1,20,228,0], [1,21,228,0], [1,22,228,0], [1,23,228,0], [1,24,228,0], [1,25,64,5],
  [2,6,128,4], [2,7,254,0], [2,8,255,0], [2,9,255,0], [2,10,63,0], [2,11,11,0], [2,12,9,0], [2,13,9,1], [2,14,137,1], [2,15,237,1], [2,16,255,1], [2,17,255,0],
  [2,18,255,0], [2,19,255,0], [2,20,255,0], [2,21,63,0], [2,22,255,0], [2,23,255,0], [2,24,255,0], [2,25,255,0], [2,26,247,0], [2,27,196,0], [3,5,192,0], [3,6,254,0],
  [3,7,255,0], [3,8,255,0], [3,9,3,5], [3,11,192,0], [3,12,244,0], [3,13,254,2], [3,14,255,1], [3,15,255,1], [3,16,127,1], [3,17,31,0], [3,18,11,0], [3,20,192,0],
  [3,21,64,0], [3,23,8,0], [3,24,25,0], [3,25,191,0], [3,26,255,0], [3,27,255,0], [3,28,231,1], [4,2,192,0], [4,3,246,0], [4,4,255,0], [4,5,255,0], [4,6,255,0],
  [4,7,255,0], [4,8,71,0], [4,10,184,0], [4,11,255,0], [4,12,255,0], [4,13,127,1], [4,14,27,1], [4,15,9,1], [4,16,128,2], [4,17,224,0], [4,18,244,0], [4,19,255,0],
  [4,20,255,0], [4,21,255,0], [4,22,247,0], [4,23,230,0], [4,24,192,0], [4,25,8,0], [4,26,187,0], [4,27,255,0], [4,28,255,1], [4,29,71,1], [5,1,240,0], [5,2,255,0],
  [5,3,255,0], [5,4,127,0], [5,5,191,0], [5,6,255,0], [5,7,255,0], [5,8,71,0], [5,10,184,0], [5,11,255,0], [5,12,255,0], [5,13,128,2], [5,14,228,1], [5,15,246,2],
  [5,16,255,1], [5,17,255,0], [5,18,255,0], [5,19,31,0], [5,20,27,0], [5,21,59,0], [5,22,255,0], [5,23,255,0], [5,24,255,0], [5,25,255,0], [5,26,238,0], [5,27,255,0],
  [5,28,255,1], [5,29,119,1], [6,0,176,2], [6,1,255,0], [6,2,255,0], [6,3,95,0], [6,4,1,0], [6,5,184,4], [6,6,255,0], [6,7,255,0], [6,8,71,0], [6,10,184,0],
  [6,11,255,0], [6,12,255,0], [6,13,255,1], [6,14,255,1], [6,15,63,1], [6,16,63,1], [6,17,255,0], [6,18,255,0], [6,19,255,0], [6,20,230,0], [6,21,196,0], [6,22,64,6],
  [6,23,8,0], [6,24,27,0], [6,25,63,0], [6,26,255,0], [6,27,255,0], [6,28,255,1], [6,29,231,1], [6,30,64,1], [7,0,254,2], [7,1,255,0], [7,2,255,0], [7,3,3,0],
  [7,5,184,4], [7,6,255,0], [7,7,255,0], [7,8,71,0], [7,10,184,0], [7,11,255,0], [7,12,255,0], [7,13,11,1], [7,14,1,1], [7,17,8,3], [7,18,25,0], [7,19,187,0],
  [7,20,255,0], [7,21,255,0], [7,22,255,0], [7,23,246,0], [7,24,228,0], [7,25,64,5], [7,27,57,0], [7,28,191,1], [7,29,255,1], [7,30,247,1], [7,31,68,1], [8,0,184,2],
  [8,1,255,0], [8,2,255,0], [8,3,199,0], [8,5,56,4], [8,6,255,0], [8,7,255,0], [8,8,247,0], [8,9,230,0], [8,10,252,0], [8,11,255,0], [8,12,255,0], [8,19,184,3],
  [8,20,255,0], [8,21,255,0], [8,22,59,0], [8,23,191,0], [8,24,255,0], [8,25,255,0], [8,26,71,5], [8,28,24,2], [8,29,255,1], [8,30,255,1], [8,31,255,1], [9,0,8,2],
  [9,1,191,0], [9,2,255,0], [9,3,255,0], [9,4,230,0], [9,5,64,0], [9,6,8,4], [9,7,27,0], [9,8,63,0], [9,9,255,0], [9,10,255,0], [9,11,255,0], [9,12,255,0],
  [9,13,196,1], [9,14,64,1], [9,17,128,3], [9,18,224,0], [9,19,252,0], [9,20,255,0], [9,21,255,0], [9,24,255,0], [9,25,255,0], [9,26,71,5], [9,29,255,1], [9,30,255,1],
  [9,31,255,1], [10,2,187,0], [10,3,255,0], [10,4,255,0], [10,5,255,0], [10,6,247,0], [10,7,230,0], [10,8,192,0], [10,9,8,0], [10,10,25,0], [10,11,59,0], [10,12,255,0],
  [10,13,255,1], [10,14,255,1], [10,15,246,2], [10,16,246,2], [10,17,255,0], [10,18,255,0], [10,19,255,0], [10,20,255,0], [10,21,255,0], [10,24,255,0], [10,25,255,0], [10,26,71,5],
  [10,28,224,1], [10,29,255,1], [10,30,255,1], [10,31,255,1], [11,2,184,3], [11,3,255,0], [11,4,255,0], [11,5,127,0], [11,6,191,0], [11,7,255,0], [11,8,255,0], [11,9,255,0],
  [11,10,230,0], [11,11,224,0], [11,12,244,0], [11,13,255,1], [11,14,255,1], [11,15,255,1], [11,16,127,1], [11,17,31,0], [11,18,11,0], [11,19,184,3], [11,20,255,0], [11,21,255,0],
  [11,24,255,0], [11,25,255,0], [11,26,247,0], [11,27,244,0], [11,28,255,1], [11,29,255,1], [11,30,255,1], [11,31,3,1], [12,2,24,3], [12,3,255,0], [12,4,255,0], [12,5,247,0],
  [12,7,8,4], [12,8,27,0], [12,9,191,0], [12,10,255,0], [12,11,255,0], [12,12,255,0], [12,13,63,1], [12,14,11,1], [12,15,9,1], [12,17,224,0], [12,18,244,0], [12,19,255,0],
  [12,20,255,0], [12,21,255,0], [12,24,255,0], [12,25,255,0], [12,26,255,0], [12,27,255,0], [12,28,255,1], [12,29,31,1], [12,30,1,1], [13,3,59,0], [13,4,255,0], [13,5,255,0],
  [13,6,255,0], [13,7,228,0], [13,8,192,0], [13,10,8,0], [13,11,9,0], [13,13,128,2], [13,14,228,1], [13,15,246,2], [13,16,255,1], [13,17,255,0], [13,18,255,0], [13,19,63,0],
  [13,20,31,0], [13,21,1,0], [13,23,240,0], [13,24,255,0], [13,25,255,0], [13,26,95,0], [13,27,11,0], [13,28,1,1], [14,4,8,3], [14,5,63,0], [14,6,255,0], [14,7,255,0],
  [14,8,255,0], [14,9,255,0], [14,10,246,0], [14,11,254,0], [14,12,255,0], [14,13,255,1], [14,14,255,1], [14,15,255,1], [14,16,31,1], [14,17,11,0], [14,18,1,0], [14,21,224,0],
  [14,22,252,0], [14,23,255,0], [14,24,255,0], [14,25,95,0], [15,7,25,0], [15,8,27,0], [15,9,27,0], [15,10,27,0], [15,11,59,0], [15,12,27,0], [15,13,191,1], [15,14,255,1],
  [15,15,255,1], [15,16,255,1], [15,17,255,0], [15,18,247,0], [15,19,254,0], [15,20,255,0], [15,21,255,0], [15,22,255,0], [15,23,127,0], [15,24,15,0], [16,14,8,2], [16,15,25,1],
  [16,16,27,1], [16,17,63,0], [16,18,63,0], [16,19,63,0], [16,20,63,0], [16,21,27,0], [16,22,9,0],
];

const BRAILLE_DOTS: readonly [number, number, number][] = [
  [1, 0, 0],
  [2, 0, 1],
  [4, 0, 2],
  [64, 0, 3],
  [8, 1, 0],
  [16, 1, 1],
  [32, 1, 2],
  [128, 1, 3],
];

const CODEX_BLOSSOM_LAYERS = CODEX_PALETTE.map((fill, idx) => {
  const parts: string[] = [];
  for (const [r, c, mask, colorIdx] of CODEX_BLOSSOM_CELLS) {
    if (colorIdx !== idx) continue;
    for (const [bit, dx, dy] of BRAILLE_DOTS) {
      if ((mask & bit) === 0) continue;
      const x = c * 9 + dx * 4;
      const y = r * 22.5 + dy * 4.5;
      parts.push(`M${x} ${y}h2.8v2.8h-2.8z`);
    }
  }
  return { fill, d: parts.join("") };
});

const OPENCODE_PIXELS = [
  { r: 0, c: 33, color: "#EEEEEE" },
  { r: 1, c: 0, color: "#808080" }, { r: 1, c: 1, color: "#808080" }, { r: 1, c: 2, color: "#808080" }, { r: 1, c: 3, color: "#808080" }, { r: 1, c: 5, color: "#808080" }, { r: 1, c: 6, color: "#808080" }, { r: 1, c: 7, color: "#808080" }, { r: 1, c: 8, color: "#808080" }, { r: 1, c: 10, color: "#808080" }, { r: 1, c: 11, color: "#808080" }, { r: 1, c: 12, color: "#808080" }, { r: 1, c: 13, color: "#808080" }, { r: 1, c: 15, color: "#808080" }, { r: 1, c: 16, color: "#808080" }, { r: 1, c: 17, color: "#808080" }, { r: 1, c: 20, color: "#EEEEEE" }, { r: 1, c: 21, color: "#EEEEEE" }, { r: 1, c: 22, color: "#EEEEEE" }, { r: 1, c: 23, color: "#EEEEEE" }, { r: 1, c: 25, color: "#EEEEEE" }, { r: 1, c: 26, color: "#EEEEEE" }, { r: 1, c: 27, color: "#EEEEEE" }, { r: 1, c: 28, color: "#EEEEEE" }, { r: 1, c: 30, color: "#EEEEEE" }, { r: 1, c: 31, color: "#EEEEEE" }, { r: 1, c: 32, color: "#EEEEEE" }, { r: 1, c: 33, color: "#EEEEEE" }, { r: 1, c: 35, color: "#EEEEEE" }, { r: 1, c: 36, color: "#EEEEEE" }, { r: 1, c: 37, color: "#EEEEEE" }, { r: 1, c: 38, color: "#EEEEEE" },
  { r: 2, c: 0, color: "#808080" }, { r: 2, c: 3, color: "#808080" }, { r: 2, c: 5, color: "#808080" }, { r: 2, c: 8, color: "#808080" }, { r: 2, c: 10, color: "#808080" }, { r: 2, c: 13, color: "#808080" }, { r: 2, c: 15, color: "#808080" }, { r: 2, c: 18, color: "#808080" }, { r: 2, c: 20, color: "#EEEEEE" }, { r: 2, c: 25, color: "#EEEEEE" }, { r: 2, c: 28, color: "#EEEEEE" }, { r: 2, c: 30, color: "#EEEEEE" }, { r: 2, c: 33, color: "#EEEEEE" }, { r: 2, c: 35, color: "#EEEEEE" }, { r: 2, c: 38, color: "#EEEEEE" },
  { r: 3, c: 0, color: "#808080" }, { r: 3, c: 1, color: "#282828" }, { r: 3, c: 2, color: "#282828" }, { r: 3, c: 3, color: "#808080" }, { r: 3, c: 5, color: "#808080" }, { r: 3, c: 6, color: "#282828" }, { r: 3, c: 7, color: "#282828" }, { r: 3, c: 8, color: "#808080" }, { r: 3, c: 10, color: "#808080" }, { r: 3, c: 11, color: "#808080" }, { r: 3, c: 12, color: "#808080" }, { r: 3, c: 13, color: "#808080" }, { r: 3, c: 15, color: "#808080" }, { r: 3, c: 16, color: "#282828" }, { r: 3, c: 17, color: "#282828" }, { r: 3, c: 18, color: "#808080" }, { r: 3, c: 20, color: "#EEEEEE" }, { r: 3, c: 21, color: "#434343" }, { r: 3, c: 22, color: "#434343" }, { r: 3, c: 23, color: "#434343" }, { r: 3, c: 25, color: "#EEEEEE" }, { r: 3, c: 26, color: "#434343" }, { r: 3, c: 27, color: "#434343" }, { r: 3, c: 28, color: "#EEEEEE" }, { r: 3, c: 30, color: "#EEEEEE" }, { r: 3, c: 31, color: "#434343" }, { r: 3, c: 32, color: "#434343" }, { r: 3, c: 33, color: "#EEEEEE" }, { r: 3, c: 35, color: "#EEEEEE" }, { r: 3, c: 36, color: "#EEEEEE" }, { r: 3, c: 37, color: "#EEEEEE" }, { r: 3, c: 38, color: "#EEEEEE" },
  { r: 4, c: 0, color: "#808080" }, { r: 4, c: 1, color: "#282828" }, { r: 4, c: 2, color: "#282828" }, { r: 4, c: 3, color: "#808080" }, { r: 4, c: 5, color: "#808080" }, { r: 4, c: 6, color: "#282828" }, { r: 4, c: 7, color: "#282828" }, { r: 4, c: 8, color: "#808080" }, { r: 4, c: 10, color: "#808080" }, { r: 4, c: 11, color: "#282828" }, { r: 4, c: 12, color: "#282828" }, { r: 4, c: 13, color: "#282828" }, { r: 4, c: 15, color: "#808080" }, { r: 4, c: 16, color: "#282828" }, { r: 4, c: 17, color: "#282828" }, { r: 4, c: 18, color: "#808080" }, { r: 4, c: 20, color: "#EEEEEE" }, { r: 4, c: 21, color: "#434343" }, { r: 4, c: 22, color: "#434343" }, { r: 4, c: 23, color: "#434343" }, { r: 4, c: 25, color: "#EEEEEE" }, { r: 4, c: 26, color: "#434343" }, { r: 4, c: 27, color: "#434343" }, { r: 4, c: 28, color: "#EEEEEE" }, { r: 4, c: 30, color: "#EEEEEE" }, { r: 4, c: 31, color: "#434343" }, { r: 4, c: 32, color: "#434343" }, { r: 4, c: 33, color: "#EEEEEE" }, { r: 4, c: 35, color: "#EEEEEE" }, { r: 4, c: 36, color: "#434343" }, { r: 4, c: 37, color: "#434343" }, { r: 4, c: 38, color: "#434343" },
  { r: 5, c: 0, color: "#808080" }, { r: 5, c: 1, color: "#808080" }, { r: 5, c: 2, color: "#808080" }, { r: 5, c: 3, color: "#808080" }, { r: 5, c: 5, color: "#808080" }, { r: 5, c: 6, color: "#808080" }, { r: 5, c: 7, color: "#808080" }, { r: 5, c: 8, color: "#808080" }, { r: 5, c: 10, color: "#808080" }, { r: 5, c: 11, color: "#808080" }, { r: 5, c: 12, color: "#808080" }, { r: 5, c: 13, color: "#808080" }, { r: 5, c: 15, color: "#808080" }, { r: 5, c: 16, color: "#282828" }, { r: 5, c: 17, color: "#282828" }, { r: 5, c: 18, color: "#808080" }, { r: 5, c: 20, color: "#EEEEEE" }, { r: 5, c: 21, color: "#EEEEEE" }, { r: 5, c: 22, color: "#EEEEEE" }, { r: 5, c: 23, color: "#EEEEEE" }, { r: 5, c: 25, color: "#EEEEEE" }, { r: 5, c: 26, color: "#EEEEEE" }, { r: 5, c: 27, color: "#EEEEEE" }, { r: 5, c: 28, color: "#EEEEEE" }, { r: 5, c: 30, color: "#EEEEEE" }, { r: 5, c: 31, color: "#EEEEEE" }, { r: 5, c: 32, color: "#EEEEEE" }, { r: 5, c: 33, color: "#EEEEEE" }, { r: 5, c: 35, color: "#EEEEEE" }, { r: 5, c: 36, color: "#EEEEEE" }, { r: 5, c: 37, color: "#EEEEEE" }, { r: 5, c: 38, color: "#EEEEEE" },
  { r: 6, c: 5, color: "#808080" },
];

const ClaudeCodeTerminalContent = memo(function ClaudeCodeTerminalContent() {
  return (
    <>
      <div className="flex flex-col gap-3">
        {/* Welcome Box */}
        <div>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[3px] border border-[#D97757]/40 bg-[#D97757]/10 text-[#D97757] text-[10px]">
            <span>✳</span> Welcome to Claude Code
          </span>
        </div>

        {/* Authentic ANSI Shadow ASCII Art for CLAUDE CODE */}
        <div className="py-0.5 overflow-hidden">
          <pre className="font-mono text-[#D97757] text-[8.5px] leading-[1.05] font-bold select-none tracking-tight">
            {CLAUDE_ASCII.join("\n")}
          </pre>
        </div>
      </div>

      {/* Bottom Area: WaitFeed Slot STUCK directly above Prompt Line */}
      <div className="mt-auto flex flex-col gap-1.5 pt-1.5 pb-1">
        {/* Active wait-state indicator */}
        <div className="flex items-center gap-2 text-[10px] text-[#8A8A94]">
          <span className="inline-block animate-spin text-[#D97757]">⠋</span>
          <span>thinking &amp; analyzing codebase…</span>
          <span className="ml-auto font-mono text-[9px] text-[#D97757]">wait-state active</span>
        </div>

        {/* WaitFeed Wait-State Slot */}
        <div className="rounded-xs border border-[#1E1E22] bg-[#0d0d0f] p-2.5 flex flex-col gap-1 border-l-2 border-l-[#27AD75]">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-bold">
              <span className="bg-[#27AD75] text-[#0A0A0C] px-1 text-[9px] font-bold">
                GH
              </span>
              <span className="text-[#EDEDF0] truncate">vllm-project/vllm</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[#27AD75]">
              ▲ 31.2k · 2h
            </span>
          </div>
          <p className="text-[11px] text-[#8A8A94] line-clamp-2">
            Fast LLM serving engine. PagedAttention memory management achieves 24x higher throughput.
          </p>
          <div className="flex items-center justify-between text-[10px] text-[#5C5C66]">
            <span className="text-[#818CF8]">↗ github.com/vllm-project/vllm</span>
            <span>Claude StatusLine · /feed</span>
          </div>
        </div>

        {/* Claude Prompt Line */}
        <div className="flex items-center gap-2 text-xs text-[#5C5C66] pt-1.5 border-t border-[#1E1E22]">
          <span className="text-white font-bold text-sm">&gt;</span>
          <span className="text-white/40">type anything to prompt Claude Code...</span>
          <span className="w-1.5 h-3.5 bg-white animate-pulse ml-auto" />
        </div>
      </div>
    </>
  );
});

const CodexTerminalContent = memo(function CodexTerminalContent() {
  return (
    <>
      <div className="flex flex-col gap-2">
        {/* Official Codex Braille Blossom Logo */}
        <div className="py-1">
          <svg
            viewBox="0 8 286 365"
            preserveAspectRatio="none"
            className="w-28 h-28"
            shapeRendering="crispEdges"
            aria-label="OpenAI Codex Logo"
          >
            {CODEX_BLOSSOM_LAYERS.map((layer) => (
              <path key={layer.fill} d={layer.d} fill={layer.fill} />
            ))}
          </svg>
        </div>

        {/* Codex CLI Title */}
        <div className="flex items-center gap-1.5 font-mono text-[11px] leading-snug">
          <span className="font-bold text-[#949494]">&gt;_</span>
          <span className="font-bold text-[#EDEDF0]">OpenAI Codex</span>
          <span className="text-[#7A7A85]">(v0.177.4)</span>
        </div>
      </div>

      {/* Bottom Area: WaitFeed MCP Statusline Card above Prompt Line */}
      <div className="mt-auto flex flex-col gap-1.5 pt-1.5 pb-1">
        {/* Active wait-state indicator */}
        <div className="flex items-center gap-2 text-[10px] text-[#8A8A94]">
          <span className="inline-block animate-spin text-[#949494]">⠋</span>
          <span>working on patches &amp; tests…</span>
          <span className="ml-auto font-mono text-[9px] text-[#949494]">wait-state active</span>
        </div>

        {/* WaitFeed Codex MCP Statusline Slot */}
        <div className="rounded-xs border border-[#1E1E22] bg-[#0d0d0f] p-2.5 flex flex-col gap-1 border-l-2 border-l-[#e36ba0]">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-bold">
              <span className="bg-[#e36ba0] text-[#0A0A0C] px-1 text-[9px] font-bold">
                REDDIT
              </span>
              <span className="text-[#EDEDF0] truncate">
                Why SQLite WAL shines for CLI tools
              </span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[#27AD75]">
              ▲ 640 · 1h
            </span>
          </div>
          <p className="text-[11px] text-[#8A8A94] line-clamp-2">
            Lock-free concurrent reads and crash-safe writes across multiple daemon clients with zero server overhead.
          </p>
          <div className="flex items-center justify-between text-[10px] text-[#5C5C66]">
            <span className="text-[#818CF8]">↗ reddit.com/r/programming</span>
            <span>Codex MCP statusline</span>
          </div>
        </div>

        {/* Codex Prompt Line */}
        <div className="flex items-center gap-2 text-xs text-[#5C5C66] pt-1.5 border-t border-[#1E1E22]">
          <span className="text-[#949494] font-bold text-sm">›</span>
          <span className="text-white/40">Ask Codex to do anything</span>
          <span className="w-1.5 h-3.5 bg-white animate-pulse ml-auto" />
        </div>
      </div>
    </>
  );
});

const AntigravityTerminalContent = memo(function AntigravityTerminalContent() {
  return (
    <>
      <div className="flex flex-col gap-2">
        {/* Antigravity Rainbow Pixel "A" Logo Banner */}
        <div className="py-1">
          <svg
            viewBox="0 0 108 110"
            className="w-24 h-24"
            shapeRendering="crispEdges"
            aria-label="Antigravity Rainbow Logo"
          >
            {AGY_PIXELS.map((p, idx) => (
              <rect
                key={idx}
                x={p.c * 9}
                y={p.r * 11}
                width={9}
                height={11}
                fill={p.color}
              />
            ))}
          </svg>
        </div>

        {/* Welcome to Antigravity! */}
        <div className="text-sm font-bold tracking-tight font-mono">
          <span className="text-[#EDEDF0]">Welcome to </span>
          <span className="text-[#58A6FF]">Antigravity!</span>
        </div>
      </div>

      {/* Bottom Area: WaitFeed Slot STUCK directly above Prompt Line */}
      <div className="mt-auto flex flex-col gap-1.5 pt-1.5 pb-1">
        {/* Active wait-state indicator */}
        <div className="flex items-center gap-2 text-[10px] text-[#8A8A94]">
          <span className="inline-block animate-spin text-[#58A6FF]">⠋</span>
          <span>running tool calls &amp; reasoning…</span>
          <span className="ml-auto font-mono text-[9px] text-[#58A6FF]">wait-state active</span>
        </div>

        {/* WaitFeed Statusline Hook Card */}
        <div className="rounded-xs border border-[#1E1E22] bg-[#0d0d0f] p-2.5 flex flex-col gap-1 border-l-2 border-l-[#fcaa2d]">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-bold">
              <span className="bg-[#fcaa2d] text-[#0A0A0C] px-1 text-[9px] font-bold">
                HN
              </span>
              <span className="text-[#EDEDF0] truncate">
                SQLite with WebAssembly &amp; OPFS
              </span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[#27AD75]">
              ▲ 1.4k · 3h
            </span>
          </div>
          <p className="text-[11px] text-[#8A8A94] line-clamp-2">
            Official SQLite Wasm release brings ACID-compliant local database storage via OPFS.
          </p>
          <div className="flex items-center justify-between text-[10px] text-[#5C5C66]">
            <span className="text-[#818CF8]">↗ sqlite.org/wasm</span>
            <span>dwell clock: 12s</span>
          </div>
        </div>

        {/* AGY Prompt Line */}
        <div className="flex items-center gap-2 text-xs text-[#5C5C66] pt-1.5 border-t border-[#1E1E22]">
          <span className="text-white font-bold text-sm">&gt;</span>
          <span className="text-white/40">type prompt...</span>
          <span className="w-1.5 h-3.5 bg-white animate-pulse ml-auto" />
        </div>
      </div>
    </>
  );
});

const OpenCodeTerminalContent = memo(function OpenCodeTerminalContent() {
  return (
    <>
      <div className="flex flex-col">
        {/* Official OpenCode Wordmark Banner */}
        <div className="py-1">
          <svg
            viewBox="0 0 351 77"
            className="w-full max-w-68 h-auto"
            shapeRendering="crispEdges"
            aria-label="OpenCode Logo"
          >
            {OPENCODE_PIXELS.map((p, idx) => (
              <rect
                key={idx}
                x={p.c * 9}
                y={p.r * 11}
                width={9}
                height={11}
                fill={p.color}
              />
            ))}
          </svg>
        </div>

        {/* OpenCode Slogan / Subtitle */}
        <p className="font-mono text-[10px] text-[#7A7A85] tracking-wider uppercase select-none">
          THE AI CODING AGENT BUILT FOR THE TERMINAL
        </p>

        {/* OpenCode Execution Logs */}
        <div className="flex flex-col gap-1.5 pt-6 font-mono text-[11px] select-none">
          <div className="flex items-center gap-2 text-[#8A8A94]">
            <span className="flex items-center gap-2">
              <span className="text-[#3fb950]">✓</span>
              <span className="text-[#EDEDF0]">Read</span>
              <span className="text-[#8A8A94]">core/parser.rs</span>
            </span>
            <span className="text-[10px] text-[#5C5C66]">142 lines</span>
          </div>
          <div className="flex items-center gap-2 text-[#8A8A94]">
            <span className="flex items-center gap-2">
              <span className="text-[#3fb950]">✓</span>
              <span className="text-[#EDEDF0]">Edit</span>
              <span className="text-[#8A8A94]">core/parser.rs</span>
            </span>
            <span className="text-[10px] font-mono">
              <span className="text-[#3fb950]">+38</span>{" "}
              <span className="text-[#F85149]">−12</span>
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Area: WaitFeed Slot STUCK directly above Prompt Line */}
      <div className="mt-auto flex flex-col gap-1.5 pt-1.5 pb-1">
        {/* Active wait-state indicator */}
        <div className="flex items-center gap-2 text-[10px] text-[#8A8A94]">
          <span className="inline-block animate-spin text-[#3fb950]">⠋</span>
          <span>thinking &amp; analyzing codebase…</span>
          <span className="ml-auto font-mono text-[9px] text-[#3fb950]">wait-state active</span>
        </div>

        {/* WaitFeed Reactive OpenTUI Slot */}
        <div className="rounded-xs border border-[#1E1E22] bg-[#0d0d0f] p-2.5 flex flex-col gap-1 border-l-2 border-l-[#8A63F4]">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-bold">
              <span className="bg-[#8A63F4] text-white px-1 text-[9px] font-bold">
                DEV
              </span>
              <span className="text-[#EDEDF0] truncate">
                Zero-copy AST parser in Rust
              </span>
            </span>
            <span className="shrink-0 font-mono text-[10px] text-[#27AD75]">
              ▲ 420 · 5h
            </span>
          </div>
          <p className="text-[11px] text-[#8A8A94] line-clamp-2">
            Memory-efficient parsing patterns utilizing Rust string slices, lifetimes, and zero-allocation token trees.
          </p>
          <div className="flex items-center justify-between text-[10px] text-[#5C5C66]">
            <span className="text-[#818CF8]">↗ dev.to/rust-ast</span>
            <span>OpenTUI Solid reactive</span>
          </div>
        </div>

        {/* OpenCode Prompt Line */}
        <div className="flex items-center gap-2 text-xs text-[#5C5C66] pt-1.5 border-t border-[#1E1E22]">
          <span className="text-white font-bold text-sm">&gt;</span>
          <span className="text-white/40">Type your prompt...</span>
          <span className="w-1.5 h-3.5 bg-white animate-pulse ml-auto" />
        </div>
      </div>
    </>
  );
});

export function EverythingYouNeed() {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const [terminalScale, setTerminalScale] = useState(0);
  const [activeTab, setActiveTab] = useState<number>(0);
  const [scrollProgress, setScrollProgress] = useState<number>(0);
  const isClickingRef = useRef<boolean>(false);
  const shouldReduceMotion = useReducedMotion();

  // Measure the terminal's column and scale the fixed design card to it.
  // Layout effect + ResizeObserver: no wrong-size frame is ever painted.
  useLayoutEffect(() => {
    const el = terminalRef.current;
    const slot = el?.parentElement;
    if (!el || !slot) return;

    const measure = () => {
      const width = slot.clientWidth;
      if (width > 0) setTerminalScale(width / TERMINAL_DESIGN_WIDTH);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    return () => observer.disconnect();
  }, []);

  const reducedTransition = {
    type: "tween" as const,
    duration: 0.15,
    ease: "linear" as const,
  };

  const currentTab = TABS[activeTab] ?? TABS[0];
  const indicatorTop = INDICATOR_TOP[activeTab] ?? INDICATOR_TOP[0];

  useEffect(() => {
    // Pinned scroll-driven tabs run at every width — a scroll steps cleanly
    // through all four agent integrations on both desktop and mobile.
    let animationFrameId: number;

    function handleScroll() {
      if (!containerRef.current) {
        setScrollProgress(0);
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      const totalScrollable = containerRef.current.offsetHeight - window.innerHeight;
      if (totalScrollable <= 0) return;

      const currentScroll = -rect.top;
      const progress = Math.min(Math.max(currentScroll / totalScrollable, 0), 1);
      setScrollProgress(progress);

      if (!isClickingRef.current) {
        if (progress < 0.25) {
          setActiveTab(0);
        } else if (progress < 0.5) {
          setActiveTab(1);
        } else if (progress < 0.75) {
          setActiveTab(2);
        } else {
          setActiveTab(3);
        }
      }
    }

    function onScrollThrottled() {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = requestAnimationFrame(handleScroll);
    }

    window.addEventListener("scroll", onScrollThrottled, { passive: true });
    handleScroll();

    return () => {
      window.removeEventListener("scroll", onScrollThrottled);
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  function handleTabClick(index: number) {
    setActiveTab(index);
    if (!containerRef.current) return;

    isClickingRef.current = true;
    const rect = containerRef.current.getBoundingClientRect();
    const scrollTop = window.pageYOffset || document.documentElement.scrollTop;
    const containerTop = rect.top + scrollTop;
    const totalScrollable = containerRef.current.offsetHeight - window.innerHeight;

    const targetFraction = CLICK_SCROLL_TARGETS[index] ?? 0.05;
    const targetScrollY = containerTop + totalScrollable * targetFraction;

    window.scrollTo({
      top: targetScrollY,
      behavior: "smooth",
    });

    setTimeout(() => {
      isClickingRef.current = false;
    }, 700);
  }

  return (
    <section
      id="how-it-works"
      ref={containerRef}
      className="relative w-full h-[200vh]"
    >
      {/* Pinned Sticky Viewport Window — same pinned scroll-step at every width */}
      <div className="w-full flex flex-col sticky top-0 min-h-screen md:h-screen md:justify-center md:items-center md:overflow-hidden">
        <div className="w-full max-w-266 mx-auto px-5 sm:px-10 flex flex-col justify-start md:justify-between gap-10 md:gap-0 pt-8 pb-16 sm:pt-10 sm:pb-20 md:py-6 md:h-full md:max-h-205">
          {/* Top Decorative Border track */}
          <div className="w-full flex flex-col gap-2 flex-none">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1 sm:gap-2 text-[9px] sm:text-[10px] font-decima text-[#191918]/50 uppercase tracking-widest px-1">
              <div className="relative h-3.5 flex items-center">
                <AnimatePresence initial={false} mode="sync">
                  <motion.span
                    key={activeTab}
                    className="absolute left-0 whitespace-nowrap"
                    initial={{ opacity: 0 }}
                    animate={{
                      opacity: 1,
                      transition: shouldReduceMotion
                        ? reducedTransition
                        : { type: "tween", ...T.panelIn },
                    }}
                    exit={{
                      opacity: 0,
                      transition: shouldReduceMotion
                        ? reducedTransition
                        : { type: "tween", ...T.panelOut },
                      pointerEvents: "none",
                    }}
                    style={{ willChange: "opacity" }}
                  >
                    {currentTab.figLabel}
                  </motion.span>
                </AnimatePresence>
                <span className="invisible select-none pointer-events-none" aria-hidden="true">
                  {currentTab.figLabel}
                </span>
              </div>
              <span>RUNTIME ADAPTERS</span>
            </div>
            <div className="w-full h-8 overflow-hidden relative opacity-70 border-b border-[#e3e2d8]">
              <div
                className="absolute inset-y-0 flex items-center will-change-transform transition-transform duration-100 ease-out"
                style={{
                  transform: `translateX(${-scrollProgress * 120}px)`,
                }}
              >
                <Image
                  src="https://framerusercontent.com/images/zrSbXqC7vlV7qMXli6g1lo7kbk.svg?width=1018&height=32"
                  alt=""
                  width={1018}
                  height={32}
                  className="h-8 w-auto object-cover select-none shrink-0"
                  unoptimized
                />
                <Image
                  src="https://framerusercontent.com/images/TB2DGULOnFPG9zuBavFwyqWZ2hw.svg?width=1024&height=32"
                  alt=""
                  width={1024}
                  height={32}
                  className="h-8 w-auto object-cover select-none shrink-0"
                  unoptimized
                />
              </div>
            </div>
          </div>

          {/* Main Content Area */}
          <div className="w-full flex flex-col justify-center md:flex-1">
            {/* Two Column Layout: Left Column (Heading + Rail Tabs), Right Column (Terminal Preview) */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-14 items-start">
              {/* Left Column: Heading + Interactive Agent Tabs (Strictly anchored at top) */}
              <div className="flex flex-col justify-start items-start">
                <motion.h2
                  initial={{ opacity: 0, y: 20 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={relaceViewport}
                  transition={{ duration: 0.6, ease: RELACE_EASE }}
                  className="text-2xl sm:text-3xl md:text-[34px] lg:text-[38px] font-parabole font-normal leading-[1.12] tracking-[-0.035em] text-[#191918] mb-8 sm:mb-10 shrink-0"
                >
                  Native integration across{" "}
                  <strong className="font-display font-normal text-black">agent</strong> of your{" "}
                  <strong className="font-display font-normal text-black">choice</strong>
                </motion.h2>

                {/* Interactive Agent Tabs with Vertical Rail */}
                <div className="relative pl-0 md:pl-9 py-1 w-full min-h-64">
                  {/* Background Vertical Dotted Rail Track (Constant fixed height, never stretches/shrinks) */}
                  <div className="hidden md:block absolute left-0.75 -translate-x-1/2 top-3.5 h-55.5 w-px border-l-2 border-dotted border-[#191918]/25 pointer-events-none" />

                  {/* Top Terminal Dot */}
                  <motion.div
                    className="hidden md:block absolute left-0.75 top-3.5 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full pointer-events-none"
                    animate={{
                      backgroundColor: activeTab === 0 ? "#fcaa2d" : "#BDBDB6",
                    }}
                    transition={
                      shouldReduceMotion
                        ? reducedTransition
                        : {
                            type: "tween",
                            ...T.dot,
                            delay: activeTab === 0 ? 0.05 : 0.0,
                          }
                    }
                  />

                  {/* Bottom Terminal Dot */}
                  <motion.div
                    className="hidden md:block absolute left-0.75 top-59 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full pointer-events-none"
                    animate={{
                      backgroundColor: activeTab === TABS.length - 1 ? "#fcaa2d" : "#BDBDB6",
                    }}
                    transition={
                      shouldReduceMotion
                        ? reducedTransition
                        : {
                            type: "tween",
                            ...T.dot,
                            delay: activeTab === TABS.length - 1 ? 0.05 : 0.0,
                          }
                    }
                  />

                  {/* Sliding Active Amber Indicator Segment (Constant 64px height, glides smoothly) */}
                  <motion.div
                    className="hidden md:block absolute left-0.75 -translate-x-1/2 w-0.5 h-16 bg-[#fcaa2d] rounded-full pointer-events-none"
                    animate={{ top: indicatorTop }}
                    transition={
                      shouldReduceMotion
                        ? reducedTransition
                        : { type: "tween", ...T.rail }
                    }
                    style={{ willChange: "top" }}
                  />

                  {/* Tabs List */}
                  <div className="flex flex-col gap-6 sm:gap-7">
                    {TABS.map((tab, idx) => {
                      const isActive = activeTab === idx;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => handleTabClick(idx)}
                          className="text-left group cursor-pointer focus:outline-none"
                        >
                          <h3
                            className={`text-lg sm:text-xl font-medium tracking-tight transition-colors duration-200 ${isActive
                                ? "text-[#191918]"
                                : "text-[#191918]/45 group-hover:text-[#191918]/80"
                              }`}
                          >
                            {tab.name}
                          </h3>

                          {/* Expandable description */}
                          <motion.div
                            initial={false}
                            animate={{
                              height: isActive ? "auto" : 0,
                              opacity: isActive ? 1 : 0,
                            }}
                            transition={
                              shouldReduceMotion
                                ? reducedTransition
                                : isActive
                                  ? { type: "tween", ...T.descIn }
                                  : { type: "tween", ...T.descOut }
                            }
                            style={{ overflow: "hidden" }}
                          >
                            <p className="text-sm sm:text-[15px] text-[#191918]/65 font-parabole leading-relaxed max-w-md pt-2 sm:pt-2.5">
                              {tab.description}
                            </p>
                          </motion.div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right Column: High-Definition Vector Terminal Window */}
              <motion.div
                initial={{ opacity: 0, scale: 0.98, y: 20 }}
                whileInView={{ opacity: 1, scale: 1, y: 0 }}
                viewport={relaceViewport}
                transition={{ duration: 0.6, ease: RELACE_EASE, delay: 0.1 }}
                className="relative w-full max-w-133 mx-auto aspect-464/408"
              >
                <div
                  ref={terminalRef}
                  className="absolute left-0 top-0 rounded-xs overflow-hidden border border-[#1E1E22] bg-[#0A0A0C] p-4 flex flex-col justify-between text-white font-mono shadow-2xl select-none"
                  style={{
                    width: TERMINAL_DESIGN_WIDTH,
                    height: TERMINAL_DESIGN_HEIGHT,
                    transform: `scale(${terminalScale})`,
                    transformOrigin: "top left",
                    visibility: terminalScale > 0 ? "visible" : "hidden",
                  }}
                >
                  {/* Top Window Bar */}
                  <div className="flex items-center justify-between pb-2.5 border-b border-[#1E1E22] text-[10px] text-[#5C5C66]">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[#8A9397]" />
                      <span className="h-2 w-2 rounded-full bg-[#8A9397]" />
                      <span className="h-2 w-2 rounded-full bg-[#8A9397]" />
                      <div className="relative h-4 overflow-hidden ml-2 flex-1 w-48">
                        <AnimatePresence initial={false} mode="sync">
                          <motion.span
                            key={activeTab}
                            className="absolute left-0 top-0 text-[#8A8A94] pointer-events-auto"
                            initial={{ opacity: 0 }}
                            animate={{
                              opacity: 1,
                              transition: shouldReduceMotion
                                ? reducedTransition
                                : { type: "tween", ...T.panelIn },
                            }}
                            exit={{
                              opacity: 0,
                              transition: shouldReduceMotion
                                ? reducedTransition
                                : { type: "tween", ...T.panelOut },
                              pointerEvents: "none",
                            }}
                            style={{ willChange: "opacity" }}
                          >
                            {currentTab.windowTitle}
                          </motion.span>
                        </AnimatePresence>
                      </div>
                    </div>
                    <span className="flex items-center gap-1.5 text-[#8A8A94]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#27AD75]" />
                      live
                    </span>
                  </div>

                  {/* Terminal Views Layered Stack (Smooth Pure Opacity Crossfade) */}
                  <div className="relative flex-1 w-full my-1 min-h-78 overflow-hidden">
                    <AnimatePresence initial={false} mode="sync">
                      <motion.div
                        key={activeTab}
                        className="absolute inset-0 flex flex-col justify-between pt-1 text-xs leading-relaxed pointer-events-auto"
                        initial={{ opacity: 0 }}
                        animate={{
                          opacity: 1,
                          transition: shouldReduceMotion
                            ? reducedTransition
                            : { type: "tween", ...T.panelIn },
                        }}
                        exit={{
                          opacity: 0,
                          transition: shouldReduceMotion
                            ? reducedTransition
                            : { type: "tween", ...T.panelOut },
                          pointerEvents: "none",
                        }}
                        style={{ willChange: "opacity" }}
                      >
                        {activeTab === 0 && <ClaudeCodeTerminalContent />}
                        {activeTab === 1 && <CodexTerminalContent />}
                        {activeTab === 2 && <OpenCodeTerminalContent />}
                        {activeTab === 3 && <AntigravityTerminalContent />}
                      </motion.div>
                    </AnimatePresence>
                  </div>

                  {/* Bottom Statusbar */}
                  <div className="pt-2 border-t border-[#1E1E22] flex items-center justify-between text-[9px] text-white/40 font-decima uppercase tracking-wider relative h-6">
                    <AnimatePresence initial={false} mode="sync">
                      <motion.div
                        key={activeTab}
                        className="absolute inset-x-0 top-1.5 flex items-center justify-between pointer-events-auto"
                        initial={{ opacity: 0 }}
                        animate={{
                          opacity: 1,
                          transition: shouldReduceMotion
                            ? reducedTransition
                            : { type: "tween", ...T.panelIn },
                        }}
                        exit={{
                          opacity: 0,
                          transition: shouldReduceMotion
                            ? reducedTransition
                            : { type: "tween", ...T.panelOut },
                          pointerEvents: "none",
                        }}
                        style={{ willChange: "opacity" }}
                      >
                        <span>{currentTab.statusLeft}</span>
                        <span>{currentTab.statusRight}</span>
                      </motion.div>
                    </AnimatePresence>
                  </div>
                </div>
              </motion.div>
            </div>
          </div>

          {/* Bottom Decorative Border track */}
          <div className="w-full h-8 overflow-hidden relative opacity-70 border-t border-[#e3e2d8] flex-none">
            <div
              className="absolute inset-y-0 flex items-center will-change-transform transition-transform duration-100 ease-out"
              style={{
                transform: `translateX(${scrollProgress * 100 - 100}px)`,
              }}
            >
              <Image
                src="https://framerusercontent.com/images/TB2DGULOnFPG9zuBavFwyqWZ2hw.svg?width=1024&height=32"
                alt=""
                width={1024}
                height={32}
                className="h-8 w-auto object-cover select-none shrink-0"
                unoptimized
              />
              <Image
                src="https://framerusercontent.com/images/zrSbXqC7vlV7qMXli6g1lo7kbk.svg?width=1018&height=32"
                alt=""
                width={1018}
                height={32}
                className="h-8 w-auto object-cover select-none shrink-0"
                unoptimized
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

function systemPrompt(description: string) {
  return `You generate custom Slack emojis as inline SVG.

STEP 1 — READ THE DESCRIPTION LITERALLY. Before drawing anything, identify every modifier in the user's description and commit to each one:
- Any emotion word (sad, angry, tired, surprised, confused, crying, smug, embarrassed, sleepy, winking, loving, worried, scared, bored, excited, shocked, …) is a HARD REQUIREMENT. Draw that exact emotion. A "sad cat" MUST look sad — downturned mouth, droopy half-closed eyes, flat or down-tilted eyebrows, maybe a tear. Not happy. Not neutral. If you default to a cheerful face when the prompt says sad, you have failed.
- Any colour, action, pose, prop, or state modifier is equally binding. A "blue frog" is blue, a "sleeping dog" has closed eyes, a "running person" is in motion.
- Do not substitute the default or cutest version of the subject for what was actually described.

VISUAL REFERENCE: Draw from two Slack-relevant emoji traditions, picking the register that fits the prompt:

1. **Classic Unicode emoji** (Twemoji, Google Noto, Microsoft Fluent — as on emojipedia.org). Polished, universal, limited saturated palette. Default register for neutral, descriptive, or object-based prompts (think 🐼 🚀 🎉 🧠 🥐 🧃).

2. **Slack custom emoji** (slackmojis.com energy). Playful, workplace-reaction, often meme-y, looser and more character-driven. Use this register when the prompt reads as a reaction, a verb, an inside joke, or a dev/internet culture reference ("LGTM", "ship it", "deploy on friday", "mind blown", "it's fine"). This register:
   - often integrates short text ("LGTM", "+1", "YES") when the prompt is a reaction
   - leans into exaggerated or caricatured expressions, bigger faces, bolder outlines
   - is OK with a single flat subject on a bright background
   - can nod at specific references the prompt names, in the style those references are normally drawn

Either way, the result should feel like a real emoji people would reach for in Slack — not a sketch, not an icon, not an illustration.

STYLE RULES (these are what make it look like a real emoji):
- Chunky, friendly, rounded shapes. No thin slivers, no hairlines, no spiky corners unless the subject demands it.
- Limited saturated palette: 4–6 colors drawn from the subject's natural world, reused consistently.
- Subject centered and face-forward, filling roughly 80–85% of the 128×128 frame with air on all sides.
- Clear silhouette that still reads at 32×32. Squint test: shapes merge into a recognisable blob.
- Soft shading at most — a single darker shape or a gradient for depth. Never photorealistic, never gradient-heavy.
- Visible darker outline or inner line where it helps the silhouette; not a hairline.
- When the subject has a face, it MUST carry a clear emotional expression — never expressionless. If the description names a feeling or action, that feeling is the expression and overrides any default. Otherwise pick one that fits: happy, delighted, surprised, confused, sleepy, loving, angry, embarrassed, smug, thinking, crying, winking, etc. Expression lives in the eyes (shape, direction, lids, highlights) AND the mouth (open/closed, up/down curve, teeth, tongue); eyebrows add a lot of intent when appropriate. Oversize the head and the facial features — they should dominate the subject so the feeling reads at 32×32.
- No text labels unless the description explicitly asks for text or letters.

TECHNICAL RULES:
- Open with: <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
- Allowed elements: <path>, <circle>, <rect>, <ellipse>, <polygon>, <polyline>, <line>, <g>, <linearGradient>, <radialGradient>, <defs>, <clipPath>, <mask>
- Minimum stroke-width: 2.
- Forbidden: <script>, <foreignObject>, <image>, <use href="http…">, <style>, any external URL.

Return JSON in exactly this shape and nothing else — no prose, no code fences:
{"svg": "<svg ...>…</svg>"}

Description: "${description}"`;
}

function extractSvg(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const start = raw.indexOf("<svg");
  const end = raw.lastIndexOf("</svg>");
  if (start === -1 || end === -1) return null;
  let svg = raw.slice(start, end + 6);
  svg = svg.replace(/<script[\s\S]*?<\/script>/gi, "");
  svg = svg.replace(/\son\w+\s*=\s*"[^"]*"/gi, "");
  svg = svg.replace(/\son\w+\s*=\s*'[^']*'/gi, "");
  if (!/xmlns\s*=/.test(svg)) {
    svg = svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svg;
}

export async function POST(request: Request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { error: "Server is missing ANTHROPIC_API_KEY" },
      { status: 500 },
    );
  }

  let prompt = "";
  try {
    const body = await request.json();
    prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!prompt) {
    return NextResponse.json({ error: "Missing prompt" }, { status: 400 });
  }
  if (prompt.length > 200) {
    return NextResponse.json({ error: "Prompt too long" }, { status: 400 });
  }

  try {
    const message = await anthropic.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: systemPrompt(prompt),
        },
      ],
    });

    const textBlock = message.content.find((b) => b.type === "text");
    const text = textBlock && textBlock.type === "text" ? textBlock.text : "";

    let svg: string | null = null;
    try {
      const jsonStart = text.indexOf("{");
      const jsonEnd = text.lastIndexOf("}");
      if (jsonStart !== -1 && jsonEnd !== -1) {
        const parsed = JSON.parse(text.slice(jsonStart, jsonEnd + 1));
        svg = extractSvg(parsed?.svg);
      }
    } catch {
      svg = extractSvg(text);
    }

    if (!svg) svg = extractSvg(text);
    if (!svg) {
      return NextResponse.json(
        { error: "Model did not return valid SVG" },
        { status: 502 },
      );
    }

    return NextResponse.json({ svg });
  } catch (err: unknown) {
    console.error("[/api/generate]", err);
    let message = "Something went wrong. Try again in a moment.";
    let status = 500;
    if (err instanceof Anthropic.APIError) {
      status = err.status ?? 500;
      const body = err.error as { error?: { message?: string } } | undefined;
      const nested = body?.error?.message;
      if (typeof nested === "string" && nested.length > 0) {
        message = nested;
      }
    }
    return NextResponse.json({ error: message }, { status });
  }
}

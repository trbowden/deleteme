// Claude for BEraced: the next browser action in a watched run, and written guided steps.
// Key: function secret ANTHROPIC_API_KEY (Tim enters it in Supabase). Model: CLAUDE_MODEL, default Claude Opus 5.5.
// Passwords never go to Claude: runs refer to them by name and the runner fills them in.
import Anthropic from "npm:@anthropic-ai/sdk@1.18.0";
import {
  AGENT_SYSTEM, AGENT_TOOLS, AgentError, type AgentAction, type AutoActionName, type Observation,
  observationText, taskText, toAction,
} from "./browser-agent.ts";

export const claudeConfigured = () => Boolean(Deno.env.get("ANTHROPIC_API_KEY"));
const model = () => Deno.env.get("CLAUDE_MODEL") || "claude-opus-5-5";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const effort = (): Effort => {
  const e = Deno.env.get("CLAUDE_EFFORT");
  return e === "low" || e === "high" || e === "xhigh" || e === "max" ? e : "medium";
};

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") }));

export interface Usage { input_tokens: number; output_tokens: number }

const usageOf = (u: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): Usage => ({
  input_tokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
  output_tokens: u.output_tokens ?? 0,
});

/**
 * Asks Claude for the next action. Up to two retries when its choice breaks a rule (the reason
 * goes back to it). Returns the action plus the tokens used, for the run's cost record.
 */
export async function nextAction(args: {
  action: AutoActionName;
  site: { name: string; domain: string };
  username: string | null;
  directoryHint: string | null;
  observation: Observation;
  screenshotJpegB64: string | null;
  turn: number;
  history: string[];
}): Promise<{ action: AgentAction; usage: Usage }> {
  const o = args.observation;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (args.screenshotJpegB64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: args.screenshotJpegB64 } });
  content.push({ type: "text", text: observationText(o, args.turn, args.history) });
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: [{ type: "text", text: taskText(args.action, args.site, args.username, args.directoryHint) }, ...content] },
  ];
  const total: Usage = { input_tokens: 0, output_tokens: 0 };

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await anthropic().beta.messages.create({
      model: model(),
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: effort() },
      // stable prefix first (tools, then system) so it is cached across turns and runs
      system: [{ type: "text", text: AGENT_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: AGENT_TOOLS.map((t) => ({ ...t, strict: true })) as unknown as Anthropic.Beta.BetaToolUnion[],
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      messages,
    });
    const u = usageOf(res.usage);
    total.input_tokens += u.input_tokens;
    total.output_tokens += u.output_tokens;
    if (res.stop_reason === "refusal") {
      return { action: { kind: "give_up", reason: "The assistant declined to continue on this page. Use the guided steps instead.", label: "Stopped" }, usage: total };
    }
    const call = res.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (!call) {
      messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
      messages.push({ role: "user", content: "Pick one of the tools now." });
      continue;
    }
    try {
      return { action: toAction(call.name, call.input as Record<string, unknown>, o, args.site.domain, args.action), usage: total };
    } catch (e) {
      if (!(e instanceof AgentError)) throw e;
      messages.push({ role: "assistant", content: res.content as Anthropic.Beta.BetaContentBlockParam[] });
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: call.id, is_error: true, content: e.message }] });
    }
  }
  return { action: { kind: "give_up", reason: "The assistant couldn't find a valid next step on this page.", label: "Stopped" }, usage: total };
}

/** Plain-language steps to delete (or clean up) an account on a site, for the guided path. */
export async function writeGuide(site: { name: string; domain: string; delete_url: string | null; notes: string | null }, action: AutoActionName): Promise<{ text: string; usage: Usage }> {
  const goal = action === "delete_account" ? "delete their account" : action === "remove_data" ? "remove their personal details (phone, addresses, cards) while keeping the account" : action === "change_password" ? "change their password and turn on two-step sign-in" : "download a copy of their data";
  const res = await anthropic().beta.messages.create({
    model: model(),
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: "You write short, accurate how-to steps for BEraced users managing their online accounts. Plain text only: a numbered list of at most 8 steps, then one line starting 'If you can't find it:' with the fallback (support contact, privacy email or a privacy-law request). Say where in the site's menus to look. If you aren't sure the site still works this way, say 'The menus may have changed' once. Don't invent URLs; use only the delete link given, if any.",
    messages: [{ role: "user", content: `Site: ${site.name} (${site.domain}).${site.delete_url ? ` Known delete link: ${site.delete_url}.` : ""}${site.notes ? ` Notes: ${site.notes}` : ""}\nThe user wants to ${goal}.` }],
  });
  if (res.stop_reason === "refusal") throw new Error("Claude couldn't write steps for this site");
  const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
  return { text, usage: usageOf(res.usage) };
}

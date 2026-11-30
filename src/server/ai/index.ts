import { AnthropicStoryModel } from "./anthropic";
import { RecordedStoryModel } from "./recorded";
import type { StoryModel } from "./model";
import { demoRecordings } from "@/demo/recordings";
import { setting } from "@/lib/setting";

/**
 * Live Claude model when ANTHROPIC_API_KEY is set. In demo mode without a key,
 * replays the recorded demo outputs so the pipeline still runs end to end.
 */
export function getStoryModel(): StoryModel | null {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (apiKey) {
    return new AnthropicStoryModel({
      apiKey,
      model: {
        write: setting("MODEL") ?? "claude-opus-5-5",
        check: setting("MODEL_CHECK") ?? "claude-sonnet-5-5",
        read: setting("MODEL_READ") ?? "claude-haiku-5-5",
      },
    });
  }
  if (process.env.DEMO_MODE === "true") return new RecordedStoryModel(demoRecordings);
  return null;
}

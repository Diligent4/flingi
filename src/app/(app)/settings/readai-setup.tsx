"use client";

import { useState } from "react";
import { Check, ChevronRight, Copy } from "lucide-react";

const READAI_WEBHOOKS = "https://app.read.ai/analytics/integrations/user/workflow/webhooks";

/** A prompt for Claude in Chrome that adds the webhook in Read.ai on the person's behalf. */
export function readAiPrompt(webhookUrl: string) {
  return `Please connect my Read.ai account to Flingi by adding a webhook. I'm already logged in to Read.ai in this browser.

1. Go to ${READAI_WEBHOOKS}
2. Create a new webhook:
   - Name: Flingi
   - URL: ${webhookUrl}
   (Read.ai sends everything by default: summary, chapters, topics, action items, key questions, transcript. There are no options to set.)
3. Save it, then click "Send Test Call" and confirm you see "Your test API call was successful!"
4. Open the webhook's "Edit Webhook" view and confirm the URL matches exactly. Close it without changing anything.

Rules:
- Don't change any other Read.ai settings, and don't edit or delete other existing webhooks.
- Flingi doesn't use Read.ai's signing key. Don't copy it anywhere.
- If Read.ai asks me to upgrade my plan, stop and tell me. Don't purchase anything.
- The status will show "Pending" until a real meeting is sent. That's expected.
- When you're done, tell me whether it saved and whether the test succeeded.`;
}

function Steps() {
  return (
    <div className="space-y-2 text-[13px] leading-relaxed">
      <ol className="list-decimal space-y-1 pl-5">
        <li>Copy your personal webhook URL above.</li>
        <li>
          Open{" "}
          <a href={READAI_WEBHOOKS} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
            Read.ai webhooks
          </a>{" "}
          and create a new webhook.
        </li>
        <li>Paste the URL, name it Flingi, save, then click Send Test Call.</li>
        <li>Read.ai shows Pending until your next meeting. That&apos;s normal. Recaps then appear in your digest.</li>
      </ol>
      <p className="text-[12.5px] text-muted-foreground">Requires a Read.ai Pro plan. Keep this URL private: anyone with it can send meetings to your digest.</p>
    </div>
  );
}

function CopyPrompt({ webhookUrl }: { webhookUrl: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="press d-shape inline-flex h-8 items-center gap-2 border-2 border-ink pr-4 pl-3 text-[13px] font-medium"
      onClick={async () => {
        await navigator.clipboard.writeText(readAiPrompt(webhookUrl));
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy prompt for Claude in Chrome"}
    </button>
  );
}

/**
 * Read.ai setup help under the webhook URL. Shown open until the first meeting
 * arrives, then tucked behind a toggle.
 */
export function ReadAiSetup({ webhookUrl, waiting }: { webhookUrl: string; waiting: boolean }) {
  const body = (
    <div className="mt-3 space-y-3">
      <Steps />
      <CopyPrompt webhookUrl={webhookUrl} />
    </div>
  );
  if (waiting) return body;
  return (
    <details className="group mt-3">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
        Setup instructions
      </summary>
      {body}
    </details>
  );
}

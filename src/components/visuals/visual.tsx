import type { VisualSpec } from "@/server/ai/schemas";
import { cn } from "@/lib/utils";
import { blockAt, type Block } from "@/lib/colors";

/**
 * Deterministic renderers for the visual specifications produced by the
 * pipeline. Each visual sits in a bold D-block (flat left, round right) and is
 * drawn with the same 3px monoline as the feed's thread.
 */
export function Visual({ spec, compact = false, index = 0 }: { spec: VisualSpec; compact?: boolean; index?: number }) {
  const block = blockAt(index);
  return (
    <figure className={cn("d-block max-w-full min-w-0 overflow-x-clip py-5 pr-10 pl-5 break-words sm:pl-6", block.bg, block.text)}>
      {spec.type === "before_after" && <BeforeAfter spec={spec} compact={compact} block={block} />}
      {spec.type === "flow" && <Flow spec={spec} />}
      {spec.type === "timeline" && <Timeline spec={spec} block={block} compact={compact} />}
      {spec.type === "metric" && <Metric spec={spec} block={block} />}
      {spec.type === "system" && <SystemDiagram spec={spec} light={block.text === "text-white"} />}
      {spec.type === "explainer" && <Explainer spec={spec} compact={compact} block={block} />}
    </figure>
  );
}

type Of<T extends VisualSpec["type"]> = Extract<VisualSpec, { type: T }>;

/** A plain monoline arrow pointing from "before" to "after", at the house stroke weight. */
function Arrow({ className }: { className?: string }) {
  return (
    <svg aria-hidden width="26" height="18" viewBox="0 0 26 18" className={cn("shrink-0", className)}>
      <path d="M0 9H23M15 1.5L22.5 9L15 16.5" fill="none" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

function BeforeAfter({ spec, compact, block }: { spec: Of<"before_after">; compact: boolean; block: Block }) {
  const points = (side: "before" | "after") => spec[side].points.slice(0, compact ? 2 : 4);
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-3 sm:gap-4">
      <div className="min-w-0">
        <div className={cn("eyebrow mb-2", block.soft)}>{spec.before.label}</div>
        <ul className="space-y-1.5">
          {points("before").map((p) => (
            <li key={p} className={cn("text-[15px] leading-snug", block.soft)}>
              {p}
            </li>
          ))}
        </ul>
      </div>
      <Arrow className="mt-6" />
      <div className="min-w-0">
        <div className="eyebrow mb-2 font-semibold">{spec.after.label}</div>
        <ul className="space-y-1.5">
          {points("after").map((p) => (
            <li key={p} className="text-[15px] leading-snug font-semibold">
              {p}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Flow({ spec }: { spec: Of<"flow"> }) {
  return (
    <ol className="flex flex-wrap items-center gap-y-2.5">
      {spec.steps.map((s, i) => (
        <li key={`${s.label}-${i}`} className="flex max-w-full items-center">
          <span className={cn("d-shape inline-flex min-h-9 max-w-full items-center gap-2 border-2 border-ink py-1 pr-4 pl-2.5 text-[14.5px] leading-tight font-medium [overflow-wrap:anywhere]", s.isNew ? "bg-sheet text-ink" : "bg-transparent")}>
            <span className="shrink-0 font-mono text-[11px] opacity-60">{String(i + 1).padStart(2, "0")}</span>
            {s.label}
          </span>
          {i < spec.steps.length - 1 && <span aria-hidden className="h-[3px] w-4 bg-current" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Dates hang off one stroke, each marked with a crossing tick, like the 4.
 * Wide screens run the stroke across; phones turn it on its side so long
 * labels get the full width.
 */
function Timeline({ spec, block, compact }: { spec: Of<"timeline">; block: Block; compact: boolean }) {
  // Compact (a story card) is narrow whatever the screen, so it always runs down the side, latest few only.
  const events = compact ? spec.events.slice(-4) : spec.events;
  // In compact, drop the wide-screen (sm:) variants so the phone layout holds at every width.
  const at = (...c: Parameters<typeof cn>) => (compact ? cn(...c).split(" ").filter((x) => !x.startsWith("sm:")).join(" ") : cn(...c));
  return (
    <ol className={at("grid sm:auto-cols-fr sm:grid-flow-col")}>
      {events.map((e, i) => {
        const last = i === events.length - 1;
        return (
          <li
            key={`${e.date}-${i}`}
            // On a short screen a story keeps the latest three: losing the oldest beats cutting off the newest.
            className={at("relative pl-8 sm:pl-0", !last && (compact ? "pb-3" : "pb-5 sm:pb-0"), compact && i < events.length - 3 && "[@media(max-height:720px)]:hidden")}
          >
            {/* Phone: one vertical stroke down the left, a short crossing tick level with each date. */}
            <span aria-hidden className={at("absolute top-0 left-[7px] w-[3px] bg-current sm:hidden", last ? "h-[11px]" : "bottom-0", i === 0 && "top-[9px]")} />
            {last ? (
              <span aria-hidden className={at("absolute top-[5px] left-[2.5px] size-3 rounded-full bg-current sm:hidden")} />
            ) : (
              <span aria-hidden className={at("absolute top-[9.5px] left-0 h-[3px] w-[17px] bg-current sm:hidden")} />
            )}
            {/* Wide: one horizontal stroke, a tick crossing it at each date. */}
            {!compact && (
              <div className="relative hidden h-6 items-center sm:flex">
                <span aria-hidden className="absolute top-1/2 left-0 h-[3px] w-full -translate-y-1/2 bg-current" style={last ? { width: "24px" } : undefined} />
                <span aria-hidden className="relative h-6 w-[3px] bg-current" />
                {last && <span aria-hidden className="relative ml-[-9px] size-3 rounded-full bg-current" />}
              </div>
            )}
            <div className={at("sm:pt-2 sm:pr-3")}>
              <div className={cn("eyebrow", last ? "font-semibold" : block.soft)}>{e.date}</div>
              <div className={cn("text-[15px] leading-snug font-medium", compact && "line-clamp-2")}>{e.label}</div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Metric({ spec, block }: { spec: Of<"metric">; block: Block }) {
  return (
    <div className="flex flex-wrap gap-x-10 gap-y-3">
      {spec.metrics.map((m) => (
        <div key={m.label} className="flex max-w-full flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-end gap-2 leading-[0.8] font-semibold tracking-[-0.04em]">
            {m.before && <span className={cn("text-[34px]", block.soft)}>{m.before}</span>}
            {m.before && <Arrow className="mb-1" />}
            <span className="text-[clamp(44px,15vw,76px)]">{m.after ?? m.value}</span>
          </div>
          <div className={cn("eyebrow max-w-[12rem] pb-1 leading-snug", block.soft)}>{m.label}</div>
        </div>
      ))}
    </div>
  );
}

/** Splits a label into lines of at most `max` characters, on word boundaries. */
function wrapLabel(label: string, max: number): string[] {
  const lines: string[] = [];
  for (const word of label.split(/\s+/)) {
    const last = lines[lines.length - 1];
    if (last && (last + " " + word).length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines.slice(0, 3);
}

/** Components as D-shapes joined by monolines. */
function SystemDiagram({ spec, light }: { spec: Of<"system">; light: boolean }) {
  const layer = new Map<string, number>(spec.nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < spec.nodes.length; pass++)
    for (const e of spec.edges) {
      const next = (layer.get(e.from) ?? 0) + 1;
      if (e.from !== e.to && next > (layer.get(e.to) ?? 0) && next < spec.nodes.length) layer.set(e.to, next);
    }
  const layers = Math.max(...layer.values()) + 1;
  const columns: string[][] = Array.from({ length: layers }, () => []);
  for (const n of spec.nodes) columns[layer.get(n.id) ?? 0].push(n.id);
  const rows = Math.max(...columns.map((c) => c.length));

  const W = 600;
  const minGap = layers > 1 ? 96 : 0;
  const nodeW = Math.min(150, (W - (layers - 1) * minGap) / layers);
  const nodeH = 52;
  const rowGap = 16;
  const H = rows * nodeH + (rows - 1) * rowGap + 30;
  const colX = (i: number) => i * ((W - nodeW) / Math.max(1, layers - 1));
  const pos = new Map<string, { x: number; y: number }>();
  columns.forEach((col, ci) => {
    const total = col.length * nodeH + (col.length - 1) * rowGap;
    const top = (H - 30 - total) / 2;
    col.forEach((id, ri) => pos.set(id, { x: layers === 1 ? (W - nodeW) / 2 : colX(ci), y: top + ri * (nodeH + rowGap) }));
  });
  const label = new Map(spec.nodes.map((n) => [n.id, n.label]));
  const line = light ? "#ffffff" : "var(--ink)";
  const r = nodeH / 2;
  const dPath = (x: number, y: number) => `M${x},${y} H${x + nodeW - r} A${r},${r} 0 0 1 ${x + nodeW - r},${y + nodeH} H${x} Z`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={spec.title ?? "System diagram"} className="h-auto w-full overflow-visible">
      {spec.edges.map((e, i) => {
        const a = pos.get(e.from)!;
        const b = pos.get(e.to)!;
        const x1 = a.x + nodeW;
        const y1 = a.y + nodeH / 2;
        const x2 = b.x;
        const y2 = b.y + nodeH / 2;
        const mx = (x1 + x2) / 2;
        return (
          <g key={i}>
            <path d={`M${x1},${y1} H${x2 - 2}`} stroke={line} strokeWidth={3} strokeDasharray={e.isNew ? undefined : "6 6"} />
            <path d={`M${x2 - 3},${y2 - 9} V${y2 + 9}`} stroke={line} strokeWidth={3} />
            {e.label && (
              <text x={mx} y={y1 + 24} textAnchor="middle" fontSize="11.5" fontFamily="var(--font-mono-face)" letterSpacing="0.1em" fill={line}>
                {e.label.toUpperCase()}
              </text>
            )}
          </g>
        );
      })}
      {spec.nodes.map((n) => {
        const p = pos.get(n.id)!;
        const lines = wrapLabel(label.get(n.id) ?? "", Math.max(8, Math.floor((nodeW - r) / 8.5)));
        return (
          <g key={n.id}>
            <path d={dPath(p.x, p.y)} fill="var(--sheet)" stroke="var(--ink)" strokeWidth={2.5} />
            <text x={p.x + 14} y={p.y + nodeH / 2 + 5 - (lines.length - 1) * 8} fontSize="16" fontWeight={600} fontFamily="var(--font-outfit)" fill="var(--ink)">
              {lines.map((l, li) => (
                <tspan key={li} x={p.x + 14} dy={li === 0 ? 0 : 16}>
                  {l}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Explainer({ spec, compact, block }: { spec: Of<"explainer">; compact: boolean; block: Block }) {
  return (
    <dl className={cn("grid gap-3", !compact && "sm:grid-cols-2")}>
      {spec.items.slice(0, compact ? 2 : 4).map((it) => (
        <div key={it.term}>
          <dt className="text-[16px] font-semibold">{it.term}</dt>
          <dd className={cn("text-[15px] leading-snug", compact && "line-clamp-3", block.soft)}>{it.detail}</dd>
        </div>
      ))}
    </dl>
  );
}

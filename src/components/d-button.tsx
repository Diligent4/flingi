import { cn } from "@/lib/utils";

const TONES = {
  outline: "border-2 border-ink bg-transparent text-ink hover:bg-ink hover:text-sheet",
  ink: "border-2 border-ink bg-ink text-sheet",
  indigo: "border-2 border-indigo bg-indigo text-white",
  lime: "border-2 border-ink bg-lime text-ink",
  ghost: "border-2 border-transparent text-ink/70 hover:text-ink",
} as const;

/** The D button: flat left side, round right side, like the D in the Diligent4 mark. */
export function DButton({
  tone = "outline",
  size = "sm",
  className,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES; size?: "sm" | "md" }) {
  return (
    <button
      type={type}
      {...props}
      className={cn(
        "d-shape press inline-flex shrink-0 items-center justify-center gap-1.5 font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4",
        size === "sm" ? "h-9 pr-4 pl-3 text-[14px]" : "h-11 pr-5 pl-4 text-[15px]",
        TONES[tone],
        className,
      )}
    />
  );
}

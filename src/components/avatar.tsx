import { cn } from "@/lib/utils";
import type { PersonDTO } from "@/lib/dto";

function initials(name: string) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

export function Avatar({ person, size = 36, className }: { person: Pick<PersonDTO, "name" | "avatarUrl" | "avatarHue">; size?: number; className?: string }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38) };
  if (person.avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- remote Google avatars, tiny and already sized
      <img src={person.avatarUrl} alt="" style={style} className={cn("shrink-0 rounded-full object-cover", className)} referrerPolicy="no-referrer" />
    );
  }
  return (
    <span
      aria-hidden
      style={{ ...style, fontSize: Math.round(size * 0.38), background: `oklch(0.8 0.16 ${person.avatarHue})`, color: "var(--ink)" }}
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full font-semibold tracking-tight", className)}
    >
      {initials(person.name)}
    </span>
  );
}

export function AvatarStack({ people, size = 24, max = 4 }: { people: PersonDTO[]; size?: number; max?: number }) {
  const shown = people.slice(0, max);
  return (
    <span className="inline-flex items-center">
      {shown.map((p, i) => (
        <Avatar key={p.id} person={p} size={size} className={cn("ring-2 ring-paper", i > 0 && "-ml-2")} />
      ))}
      {people.length > max && <span className="ml-1 text-xs text-muted-foreground">+{people.length - max}</span>}
    </span>
  );
}

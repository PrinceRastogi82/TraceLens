export type Status = "implemented" | "partial" | "planned" | "unavailable";

// Full class names on purpose: Tailwind only keeps classes it can see written out in the source.
const STYLE: Record<Status, string> = {
    implemented: "border-accent text-accent",
    partial: "border-accent text-accent",
    planned: "border-line text-muted",
    unavailable: "border-danger/60 text-danger",
};

const LABEL: Record<Status, string> = {
    implemented: "Implemented",
    partial: "Partial",
    planned: "Planned",
    unavailable: "Unavailable",
};

export function StatusBadge({ status }: { status: Status }) {
    return (
        <span className={`rounded border px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${STYLE[status]}`}>
            {LABEL[status]}
        </span>
    );
}
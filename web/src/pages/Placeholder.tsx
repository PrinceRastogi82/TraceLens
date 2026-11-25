import { StatusBadge, type Status } from "../components/StatusBadge";

interface Props {
    title: string;
    status: Status;
    needs: string[];
}

// For pages that are not built. Shows no fake data, only what is missing.
export function Placeholder({ title, status, needs }: Props) {
    return (
        <div className="max-w-xl">
            <div className="mb-3 flex items-center gap-3">
                <h1 className="text-lg font-semibold">{title}</h1>
                <StatusBadge status={status} />
            </div>
            <p className="mb-2 text-muted">Not built yet. What it needs first:</p>
            <ul className="list-disc space-y-1 pl-5">
                {needs.map((n) => (
                    <li key={n}>{n}</li>
                ))}
            </ul>
        </div>
    );
}
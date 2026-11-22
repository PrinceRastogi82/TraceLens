const BASE = process.env.CH_URL ?? "http://localhost:8123/";
const USER = process.env.CH_USER ?? "dev";
const PASSWORD = process.env.CH_PASSWORD ?? "dev";

export async function query<T>(
    sql: string,
    params: Record<string, string> = {},
): Promise<T[]> {
    const url = new URL(BASE);
    url.searchParams.set("query", `${sql} FORMAT JSONEachRow`);
    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(`param_${key}`, value);
    }
    const res = await fetch(url, {
        method: "POST",
        headers: { "X-ClickHouse-User": USER, "X-ClickHouse-Key": PASSWORD },
        signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
        throw new Error(`ClickHouse ${res.status}: ${await res.text()}`);
    }
    const text = (await res.text()).trim();
    if (text === "") return [];
    return text.split("\n").map((line) => JSON.parse(line) as T);
}
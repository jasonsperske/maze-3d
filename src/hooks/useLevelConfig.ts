import { useState, useEffect } from "react";
import { type LevelConfig, DEFAULT_LEVEL_CONFIG } from "../types/LevelConfig";

type Status = "loading" | "ready" | "error";

async function fetchConfig(kind: "level" | "sinister", level: string): Promise<Partial<LevelConfig>> {
  const res = await fetch(`/static/${kind}/${encodeURIComponent(level)}.json`);
  if (!res.ok) throw new Error(`Level "${level}" not found (${res.status})`);
  return res.json();
}

/** A sinister level is the one it shares a number with, and then whatever its own file says. */
export function useLevelConfig(level: string, sinister = false): {
  config: LevelConfig | null;
  status: Status;
  error: string | null;
} {
  const [config, setConfig] = useState<LevelConfig | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setStatus("loading");
    setError(null);

    Promise.all([fetchConfig("level", level), sinister ? fetchConfig("sinister", level) : {}])
      .then(([data, twist]) => {
        // Merge with defaults so partial configs work
        setConfig({ ...DEFAULT_LEVEL_CONFIG, ...data, ...twist });
        setStatus("ready");
      })
      .catch((err: Error) => {
        setError(err.message);
        setStatus("error");
      });
  }, [level, sinister]);

  return { config, status, error };
}

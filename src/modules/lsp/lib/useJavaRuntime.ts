import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";

export type JavaRuntimeVersion = number | null | "unknown" | undefined;

export function useJavaRuntime(active: boolean) {
  const [javaVersion, setJavaVersion] = useState<JavaRuntimeVersion>();
  const requestId = useRef(0);
  const refreshJavaVersion = useCallback(async () => {
    const request = ++requestId.current;
    setJavaVersion(undefined);
    const version = await invoke<number | null>(
      "lsp_jdtls_runtime_version",
    ).catch(() => "unknown" as const);
    if (request === requestId.current) setJavaVersion(version);
  }, []);

  useEffect(() => {
    if (!active) return;
    void refreshJavaVersion();
    return () => {
      requestId.current += 1;
    };
  }, [active, refreshJavaVersion]);

  return { javaVersion, setJavaVersion, refreshJavaVersion };
}

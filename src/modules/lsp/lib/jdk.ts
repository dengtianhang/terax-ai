import { invoke } from "@tauri-apps/api/core";

export const JDTLS_MIN_JAVA = 21;

export type JdkVersion = { major: number; version: string };
export type InstalledJdk = { major: number; javaHome: string };

export function installedJdks(): Promise<InstalledJdk[]> {
  return invoke<InstalledJdk[]>("lsp_installed_jdks");
}

export function javaInitializationOptions(jdks: readonly InstalledJdk[]) {
  // JDT LS 1.61 advertises project language levels through Java 25.
  const runtimes = jdks
    .filter(({ major }) => major <= 25)
    .map(({ major, javaHome }) => ({
      name: major === 8 ? "JavaSE-1.8" : `JavaSE-${major}`,
      path: javaHome,
    }));
  return {
    extendedClientCapabilities: { classFileContentsSupport: true },
    ...(runtimes.length ? { settings: { java: { configuration: { runtimes } } } } : {}),
  };
}

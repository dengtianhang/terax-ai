import { resolveLanguageId } from "@/modules/editor/lib/languageResolver";

const PROJECT_MANIFESTS = new Map([
  ["build.gradle", "java"],
  ["build.gradle.kts", "java"],
  ["cargo.toml", "rs"],
  ["cmakelists.txt", "cpp"],
  ["composer.json", "php"],
  ["gemfile", "rb"],
  ["go.mod", "go"],
  ["go.work", "go"],
  ["jsconfig.json", "js"],
  ["package.json", "js"],
  ["pipfile", "py"],
  ["pom.xml", "java"],
  ["pyproject.toml", "py"],
  ["requirements.txt", "py"],
  ["settings.gradle", "java"],
  ["settings.gradle.kts", "java"],
  ["tsconfig.json", "ts"],
]);

export function projectLanguageIds(files: readonly string[]): string[] {
  const languages = new Set<string>();
  for (const path of files) {
    const language =
      PROJECT_MANIFESTS.get(path.toLowerCase()) ?? resolveLanguageId(path);
    // Config files are common in projects written in other languages.
    if (language && language !== "json" && language !== "yaml") {
      languages.add(language);
    }
  }
  return [...languages];
}

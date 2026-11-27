export type JavaClassSource = {
  title: string;
  content: string;
  line: number;
  character: number;
};

export type LspNavigator = {
  openFile: (path: string, line: number, column: number) => void;
  openJavaSource: (source: JavaClassSource) => void;
};

let current: LspNavigator | null = null;

export function setLspNavigator(nav: LspNavigator | null): void {
  current = nav;
}

export function getLspNavigator(): LspNavigator | null {
  return current;
}

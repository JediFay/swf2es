// Only the editor features used by the playground. The TypeScript worker
// supplies completions, diagnostics and the JavaScript that Run executes.
import { editor, KeyCode, KeyMod, Uri } from "monaco-editor/editor/editor.api.js";
import "monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js";
import "monaco-editor/editor/contrib/clipboard/browser/clipboard.js";
import "monaco-editor/editor/contrib/comment/browser/comment.js";
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "monaco-editor/editor/contrib/hover/browser/hoverContribution.js";
import "monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js";
import "monaco-editor/editor/contrib/parameterHints/browser/parameterHints.js";
import "monaco-editor/editor/contrib/suggest/browser/suggestController.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import * as ts from "monaco-editor/languages/features/typescript/register.js";

const uri = Uri.parse("file:///script.ts");
declare const SCRIPTING_TYPES: { filePath: string; content: string }[];

function theme(): void {
  const light = document.documentElement.dataset.theme === "light";
  // Monaco refuses #fff, which the build's minifier makes of #ffffff.
  const background = getComputedStyle(document.documentElement)
    .getPropertyValue("--swf2es-code")
    .trim()
    .replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  editor.defineTheme("swf2es", {
    base: light ? "vs" : "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": background,
      "editor.lineHighlightBackground": light ? "#f0f2f7" : "#171922",
    },
  });
  editor.setTheme("swf2es");
}

export function scriptEditor(container: HTMLElement, base: string, run: () => void) {
  self.MonacoEnvironment = {
    getWorker(_, label) {
      return new Worker(base + (label === "typescript" ? "ts.worker.js" : "editor.worker.js"));
    },
  };

  ts.typescriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.None,
    strict: true,
    skipLibCheck: true,
  });
  // Both files belong to one TypeScript project, even before the first
  // time someone opens the declaration tab.
  ts.typescriptDefaults.setEagerModelSync(true);
  ts.typescriptDefaults.setDiagnosticsOptions({ onlyVisible: true });
  const model = editor.createModel("", "typescript", uri);
  const types = editor.createModel("", "typescript", Uri.parse("file:///classes.d.ts"));
  theme();
  new MutationObserver(theme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  const view = editor.create(container, {
    model,
    theme: "swf2es",
    ariaLabel: "TypeScript for this movie",
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    fontSize: 14,
    lineHeight: 23,
    lineNumbersMinChars: 3,
    tabSize: 2,
    fontFamily: '"JetBrains Mono Variable", monospace',
    padding: { top: 16, bottom: 16 },
    folding: false,
    renderLineHighlight: "line",
    wordWrap: "on",
    fixedOverflowWidgets: true,
    scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
  });
  view.addCommand(KeyMod.CtrlCmd | KeyCode.Enter, () => {
    if (view.getModel() === model) {
      run();
    }
  });

  const scriptTab = document.getElementById("script-tab") as HTMLButtonElement;
  const typesTab = document.getElementById("types-tab") as HTMLButtonElement;
  const positions = new Map<editor.ITextModel, editor.ICodeEditorViewState | null>();
  function show(tab: HTMLButtonElement): void {
    const readOnly = tab === typesTab;
    const next = readOnly ? types : model;
    const current = view.getModel();
    if (!current || current === next || tab.hidden) {
      return;
    }

    positions.set(current, view.saveViewState());
    for (const button of [scriptTab, typesTab]) {
      button.tabIndex = button === tab ? 0 : -1;
      button.setAttribute("aria-selected", String(button === tab));
    }

    container.setAttribute("aria-labelledby", tab.id);
    view.updateOptions({
      readOnly,
      domReadOnly: readOnly,
      ariaLabel: readOnly ? "TypeScript declarations" : "TypeScript for this movie",
    });
    view.setModel(next);
    view.restoreViewState(positions.get(next) ?? null);
  }

  for (const tab of [scriptTab, typesTab]) {
    tab.addEventListener("click", () => show(tab));
    tab.addEventListener("keydown", (event) => {
      if (typesTab.hidden) {
        return;
      }

      let next: HTMLButtonElement;
      switch (event.key) {
        case "ArrowLeft":
        case "ArrowRight":
          next = tab === scriptTab ? typesTab : scriptTab;
          break;
        case "Home":
          next = scriptTab;
          break;
        case "End":
          next = typesTab;
          break;
        default:
          return;
      }

      event.preventDefault();
      show(next);
      next.focus();
    });
  }

  return {
    model,
    types(avm1: boolean, declarations?: string) {
      show(scriptTab);
      positions.clear();
      typesTab.hidden = !declarations;
      types.setValue(declarations ?? "");
      let movie = 'import("./scripting").ScriptedMovie';
      if (avm1) {
        movie = 'import("./avm1-scripting").Avm1Movie';
      } else if (declarations) {
        movie = 'import("./classes").Movie';
      }

      ts.typescriptDefaults.setExtraLibs([
        ...SCRIPTING_TYPES,
        {
          filePath: "file:///movie.d.ts",
          content: `
          declare const movie: ${movie};
          type MovieObject = import("./scripting").MovieObject;
          type MovieEvent = import("./scripting").MovieEvent;
          type Avm1Clip = import("./avm1-scripting").Avm1Clip;
          type Avm1Object = import("./avm1-scripting").Avm1Object;
          declare module "@swf2es/web" {
            export type ScriptedMovie = import("./scripting").ScriptedMovie;
          }
          declare module "@swf2es/player" {
            interface Scripting { rt: { describeType(): import("./inspect").TypeDescription } }
            export type Avm1Type = import("./describe").Avm1Type;
          }
        `,
        },
      ]);
    },
    async compile(): Promise<string> {
      const worker = await (await ts.getTypeScriptWorker())(uri);
      const [problem] = await worker.getSyntacticDiagnostics(uri.toString());
      if (problem) {
        const { lineNumber } = model.getPositionAt(problem.start ?? 0);
        const message = problem.messageText;
        throw new SyntaxError(
          `Line ${lineNumber}: ${typeof message === "string" ? message : message.messageText}`,
        );
      }

      const output = await worker.getEmitOutput(uri.toString());
      if (output.emitSkipped || !output.outputFiles.length) {
        throw new Error("TypeScript could not compile this script.");
      }

      return output.outputFiles[0].text;
    },
  };
}

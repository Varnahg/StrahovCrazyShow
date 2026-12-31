import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { getLocale, setLocale, t } from "../client/i18n";

const source = ts.createSourceFile("ui.tsx", readFileSync(new URL("../client/ui.tsx", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let button = "", status = "";
function findControls(node: ts.Node) {
  if (ts.isJsxElement(node)) {
    if (node.openingElement.getText(source).includes('className="reconnect primary"'))
      button = node.getText(source);
    if (node.openingElement.getText(source).includes('role="status"') && node.getText(source).includes("Odpojeno"))
      status = node.getText(source);
  }
  ts.forEachChild(node, findControls);
}
findControls(source);
assert.ok(button && status);
const render = new Script(ts.transpileModule(`([(${button}),(${status})])`, {
  fileName: "controls.tsx",
  compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 },
}).outputText);

test("the actual status and manual control agree in both languages throughout recovery", () => {
  const previous = getLocale();
  try {
    for (const locale of ["cs", "en"] as const) {
      setLocale(locale);
      let clicks = 0;
      const view = (connected: boolean | null) => render.runInNewContext({
        React, t, mode: "multi", connected, recovery: { manual: () => clicks++ },
      }) as [React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>, React.ReactElement];
      const [inProgress, waiting] = view(null);
      const progress = locale === "cs" ? "Připojuji…" : "Connecting…";
      assert.equal(inProgress.props.disabled, true);
      assert.ok(renderToStaticMarkup(inProgress).includes(progress));
      assert.ok(renderToStaticMarkup(waiting).includes(progress));
      const [manual, disconnected] = view(false);
      assert.equal(manual.props.disabled, false);
      assert.ok(renderToStaticMarkup(manual).includes(locale === "cs" ? "Obnovit spojení" : "Reconnect"));
      assert.ok(renderToStaticMarkup(disconnected).includes(t("Odpojeno · obnov spojení")));
      manual.props.onClick!({} as React.MouseEvent<HTMLButtonElement>);
      assert.equal(clicks, 1);
    }
  } finally { setLocale(previous); }
});

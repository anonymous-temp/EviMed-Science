import assert from "node:assert/strict";
import test from "node:test";
import { dictionariesIn } from "./record-client-locale.mjs";

test("locale extraction handles readable and minified factories, constants, shorthand and both schedule holders without executing code", () => {
  let cases = 0;
  for (const gap of ["", " "]) for (const quote of ['"', "'", "`"]) {
    const bundle = `factory(() => {
      throw Error('never execute');
      const NS = "schedule.catalog", value = "中文", shared = { common: value };
      const zh$1 = { ...shared, "delete.action": ${quote}删除${quote} };
      const zh = { "card.deleted": value };
      const manager = { zh, en };
      ctx.locale.register(NS, { zh: zh$1, en });
      ctx.locale.register("schedule.manager", manager);
    })`.replaceAll(" = ", `${gap}=${gap}`);
    const found = dictionariesIn(bundle, { "schedule.catalog": "delete.action", "schedule.manager": "card.deleted" });
    assert.deepEqual(found["schedule.catalog"], { common: "中文", "delete.action": "删除" });
    assert.equal(found["schedule.manager"]["card.deleted"], "中文");
    cases++;
  }
  assert.equal(cases, 6);
});

test("empty, unresolved, incomplete or duplicate records cannot overwrite a verified locale", () => {
  const register = 'ctx.locale.register("chat", { zh: { hint: "提示" } });';
  for (const bad of ["", "const zh = {};", register + register, register.replace("chat", "other"),
    register.replace('hint: "提示"', ""), register.replace('"提示"', "dynamic()"), register.replace("hint", "unknown")]) {
    assert.throws(() => dictionariesIn(bad, { chat: "hint" }));
  }
  assert.equal(dictionariesIn(register, { chat: "hint" }).chat.hint, "提示");
});

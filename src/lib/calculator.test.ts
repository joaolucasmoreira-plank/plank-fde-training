import { describe, expect, it } from "vitest";

import { CalculatorError, evaluate, maxExpressionLength } from "./calculator";

describe("evaluate", () => {
  it.each([
    ["1+2*3", 7],
    ["(1+2)*3", 9],
    ["10 - 4 - 3", 3],
    ["12 / 4 / 3", 1],
    ["7 % 4", 3],
    ["2 * 3 % 4", 2],
    ["2^3^2", 512],
    ["(2^3)^2", 64],
    ["-2^2", -4],
    ["(-2)^2", 4],
    ["2^-1", 0.5],
    ["-(3 + 4) * 2", -14],
    ["--3", 3],
    ["+5 - -5", 10],
    ["0.1 * 3", 0.30000000000000004],
    [".5 + 1.", 1.5],
    ["  ( 1 + 2 ) * ( 3 + 4 )  ", 21],
  ])("works out %s as %s", (expression, expected) => {
    expect(evaluate(expression)).toBe(expected);
  });

  it.each([
    ["1 / 0", "Division by zero."],
    ["5 % (2 - 2)", "Modulo by zero."],
  ])("refuses %s", (expression, message) => {
    expect(() => evaluate(expression)).toThrow(new CalculatorError(message));
  });

  it.each([
    ["2 +", "ends too early"],
    ["abc", 'Unexpected "a"'],
    ["(1", 'Missing ")"'],
    ["1)", 'Unexpected ")"'],
    ["2 3", 'Unexpected "3"'],
    ["* 2", 'Unexpected "*"'],
    ["", "empty"],
    ["   ", "empty"],
    ["1.2.3", 'Unexpected "0.3"'],
  ])("refuses %j, which it can't parse", (expression, message) => {
    expect(() => evaluate(expression)).toThrow(CalculatorError);
    expect(() => evaluate(expression)).toThrow(message);
  });

  it("refuses a result that isn't a finite number", () => {
    expect(() => evaluate("10^400")).toThrow("not a finite number");
    expect(() => evaluate("(-8)^0.5")).toThrow("not a finite number");
    expect(() => evaluate("1 / 10^400")).toThrow("not a finite number");
    expect(() => evaluate(`1 / 1${"0".repeat(400)}`)).toThrow(
      "not a finite number",
    );
  });

  it("refuses an expression longer than the limit, without overflowing", () => {
    const deep = "(".repeat(maxExpressionLength) + "1";
    expect(() => evaluate(deep)).toThrow(CalculatorError);
    expect(() => evaluate(deep)).toThrow(`${maxExpressionLength} characters`);
    const nested = "(".repeat(499) + "1" + ")".repeat(499);
    expect(evaluate(nested)).toBe(1);
  });
});

describe("a percentage", () => {
  it.each(["200 * 15% + 10", "1200 - 10% - 5", "15%", "(15%)", "7 % -3"])(
    "is refused for %s",
    (expression) => {
      expect(() => evaluate(expression)).toThrow(CalculatorError);
      expect(() => evaluate(expression)).toThrow("0.15");
    },
  );
});

// Arithmetic for the calculator tool, so a model never works a sum out in its
// head. A recursive-descent parser: one function per precedence level, each
// calling the next, from loosest to tightest:
//
//   expression = term (("+" | "-") term)*
//   term       = unary (("*" | "/" | "%") unary)*
//   unary      = ("-" | "+") unary | power
//   power      = primary ("^" unary)?      right to left: 2^3^2 = 2^9
//   primary    = number | "(" expression ")"
//
// A leading minus sits above power, so -2^2 = -(2^2) = -4, as in mathematics.

/** Why an expression couldn't be worked out, in words a model can act on. */
export class CalculatorError extends Error {
  name = "CalculatorError";
}

/** The longest expression taken, so deep nesting can't overflow the stack. */
export const maxExpressionLength = 1_000;

type Token = { kind: "number"; value: number } | { kind: "op"; value: string };

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const char = expression[i];
    if (/\s/.test(char)) {
      i++;
    } else if ("+-*/%^()".includes(char)) {
      tokens.push({ kind: "op", value: char });
      i++;
    } else {
      const number = /^(\d+\.?\d*|\.\d+)/.exec(expression.slice(i));
      if (number === null) {
        throw new CalculatorError(
          `Unexpected "${char}" at position ${i + 1}. Use numbers, + - * / % ^ and parentheses.`,
        );
      }
      tokens.push({ kind: "number", value: Number(number[0]) });
      i += number[0].length;
    }
  }
  return tokens;
}

/** A step's result, refused when it isn't a finite number. */
function finite(value: number): number {
  if (!Number.isFinite(value)) {
    throw new CalculatorError("The result is not a finite number.");
  }
  return value;
}

/** Works out an arithmetic expression, or throws a CalculatorError. */
export function evaluate(expression: string): number {
  if (expression.length > maxExpressionLength) {
    throw new CalculatorError(
      `The expression is longer than ${maxExpressionLength} characters.`,
    );
  }
  const tokens = tokenize(expression);
  if (tokens.length === 0)
    throw new CalculatorError("The expression is empty.");
  let position = 0;

  const peek = (): Token | undefined => tokens[position];
  const isOp = (...ops: string[]) => {
    const token = peek();
    return token?.kind === "op" && ops.includes(token.value);
  };

  function expressionLevel(): number {
    let value = term();
    while (isOp("+", "-")) {
      const op = tokens[position++].value;
      const right = term();
      value = finite(op === "+" ? value + right : value - right);
    }
    return value;
  }

  function term(): number {
    let value = unary();
    while (isOp("*", "/", "%")) {
      const op = tokens[position++].value;
      if (op === "%") refusePercentage();
      const right = unary();
      if (op === "*") {
        value = finite(value * right);
      } else if (right === 0) {
        throw new CalculatorError(
          op === "/" ? "Division by zero." : "Modulo by zero.",
        );
      } else {
        value = finite(op === "/" ? value / right : value % right);
      }
    }
    return value;
  }

  // % is a remainder, so a % with nothing to divide by, or a sign after it,
  // is a percentage the model meant, and guessing its value would be wrong.
  function refusePercentage() {
    const next = peek();
    if (
      next === undefined ||
      (next.kind === "op" && "+-)".includes(next.value))
    ) {
      throw new CalculatorError(
        "A % is a remainder, not a percentage. Write 15% as 0.15, as in 200 * 0.15 + 10. To take a remainder, put the divisor after it, in brackets if it is negative.",
      );
    }
  }

  function unary(): number {
    if (isOp("-")) {
      position++;
      return -unary();
    }
    if (isOp("+")) {
      position++;
      return unary();
    }
    return power();
  }

  function power(): number {
    const base = primary();
    if (!isOp("^")) return base;
    position++;
    // unary, not power, so the exponent may be negative (2^-1), and the
    // recursion makes ^ group from the right.
    return finite(base ** unary());
  }

  function primary(): number {
    const token = peek();
    if (token === undefined) {
      throw new CalculatorError("The expression ends too early.");
    }
    position++;
    if (token.kind === "number") return finite(token.value);
    if (token.value === "(") {
      const value = expressionLevel();
      if (!isOp(")")) throw new CalculatorError('Missing ")".');
      position++;
      return value;
    }
    throw new CalculatorError(`Unexpected "${token.value}".`);
  }

  const result = expressionLevel();
  if (position < tokens.length) {
    throw new CalculatorError(`Unexpected "${tokens[position].value}".`);
  }
  if (!Number.isFinite(result)) {
    throw new CalculatorError("The result is not a finite number.");
  }
  return result;
}

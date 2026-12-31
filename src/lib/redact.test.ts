import { describe, expect, it } from "vitest";

import { redact, traceError } from "./redact";

// Built here, so that no scanner takes them for real keys.
const secret = "a1B2c3D4e5F6g7H8i9J0k1L2";

describe("redact", () => {
  it.each([
    ["ana@example.com", "[email]"],
    ["<Ana.Maria+x@mail.example.co.uk>", "<[email]>"],
    ["joão@exemplo.com.br", "[email]"],
    ["?to=ana%40example.com&x=1", "?to=[email]&x=1"],
    ["+1 209-555-0147", "[phone]"],
    ["+12095550147", "[phone]"],
    ["+55 (11) 98765-4321", "[phone]"],
    ["(209) 555-0147", "[phone]"],
    ["(11) 98765-4321", "[phone]"],
    ["1-209-555-0147", "[phone]"],
    ["209.555.0147.", "[phone]."],
    ["4111 1111 1111 1111", "[card]"],
    ["4111-1111-1111-1111", "[card]"],
    ["4111111111111111", "[card]"],
    ["card-4111111111111111", "card-[card]"],
    ["for-4111111111111111-ok", "for-[card]-ok"],
    ["3782 822463 10005", "[card]"],
    ["5000 4111 1111 1111 1111 429", "5000 [card] 429"],
    ["tel.209-555-0147", "tel.[phone]"],
    ["209-555-0147x22", "[phone]"],
    ["11 98765-4321", "[phone]"],
    ["020 7946 0958", "[phone]"],
    ["+1\u00a0209\u00a0555\u00a00147", "[phone]"],
    ["209\u2011555\u20110147", "[phone]"],
    ["4111\u00a01111\u00a01111\u00a01111", "[card]"],
    ["123-45-6789", "[ssn]"],
    ["SSN-123-45-6789", "SSN-[ssn]"],
    ["123\u201345\u20136789", "[ssn]"],
    [`sk-ant-api03-${secret}`, "[key]"],
    [`AIza${secret}`, "[key]"],
    [`github_pat_${secret}`, "[key]"],
    [`wb_${secret}.`, "[key]."],
    [`Authorization: Bearer ${secret}`, "Authorization: Bearer [key]"],
    [`{"x-api-key": "${secret}"}`, '{"x-api-key": "[key]"}'],
    [`Invalid API key: ${secret}`, "Invalid API key: [key]"],
    [`API key provided: ${secret}`, "API key provided: [key]"],
    [`COHERE_API_KEY=${secret}`, "COHERE_API_KEY=[key]"],
    ["Bearer abcdefghijKLMNOPqrst", "Bearer [key]"],
    [`Bearer%20${secret}`, "Bearer%20[key]"],
    [`?api_key%3D${secret}`, "?api_key%3D[key]"],
    [`q=%22sk-${secret}%22`, "q=%22[key]%22"],
    ["q=%20209-555-0147", "q=%20[phone]"],
    ["?phone=209+555+0147", "?phone=[phone]"],
    ["?phone=%2B1+209+555+0147", "?phone=[phone]"],
    ["?phone=%28209%29+555-0147", "?phone=[phone]"],
    ["?phone=%2B1%20%28209%29%20555-0147", "?phone=[phone]"],
    [`token%3Dsk-${secret}`, "token%3D[key]"],
    ["q=%20123-45-6789", "q=%20[ssn]"],
    ["q=%204111111111111111", "q=%20[card]"],
    ["4111%201111%201111%201111", "[card]"],
    [String.raw`4111\u00a01111\u00a01111\u00a01111`, "[card]"],
    ["3782%20822463%2010005", "[card]"],
    ["+1 209-555-0147 +1 209-555-0148", "[phone] [phone]"],
    ["+55 11 98765-4321 +44 20 7946 0958", "[phone] [phone]"],
    ["+1 209-555-0147 429", "[phone] 429"],
    ["?phone=+1+209+555+0147", "?phone=[phone]"],
  ])("replaces %s", (text, clean) => {
    expect(redact(text)).toBe(clean);
    expect(redact(`Refused: ${text}, sorry`)).toBe(`Refused: ${clean}, sorry`);
    expect(redact(clean)).toBe(clean);
  });

  it("finds them after a line break in quoted JSON", () => {
    expect(
      redact(
        String.raw`"Ana\n209-555-0147\n123-45-6789\n4111111111111111\nsk-ant-${secret}\n(209) 555-0147\u00a0209-555-0147"`,
      ),
    ).toBe(
      String.raw`"Ana\n[phone]\n[ssn]\n[card]\n[key]\n[phone]\u00a0[phone]"`,
    );
  });

  it.each([
    "Order 4111111111111112 and invoice 4111 1111 1111 1112",
    "2026-12-31T18:06:56.340Z, 2026-12-31 18:06:56+00:00, 12/31/2026",
    "1798740413497 and 1798740413497123456",
    "$1,234,567.89, 5000.00 and 0.4111111111111111",
    "claude-haiku-5-5, claude-haiku-4-5-20251001 and gemini-3.1-flash-lite",
    "429 Too Many Requests, 529 overloaded, retry in 30000 ms",
    "prompt is too long: 215000 tokens > 200000 maximum",
    "req_011CSHoEeqs5C35K2UUqR7Fy and 3f2504e0-4f89-11d3-9a0c-0305e82c3301",
    "connect ECONNREFUSED 127.0.0.1:11434 and 192.168.100.200",
    "2095550147 and 123456789",
    "workbot/system@2 and ai@7.1.3",
    "Bearer authentication failed. Invalid API key: authentication required",
    "API key: ANTHROPIC_API_KEY is not set",
    "Missing api_key [authentication_error], Bearer error=invalid_token",
    "+3.14159265, +12500000.00 USD and ?q=report+2026-12-31",
    "Invoice 0042-2026-0001 and PO 01-2026-1234",
    "/docs/guide-to-pa-fundamentals-and-more and eu-pa-central-instance-0001",
  ])("leaves %s as it is", (text) => {
    expect(redact(text)).toBe(text);
  });
});

it("leaves no half email where a very long text is cut", () => {
  const token = `sk-${"a".repeat(9_980)}`;
  expect(traceError(`${token} ana.maria@example.com`)).not.toContain("ana");
});

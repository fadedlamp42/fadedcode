import { describe, expect, test } from "bun:test"
import type { JSONSchema7 } from "ai"
import { McpSchema } from "@/mcp/schema"

// Anthropic's tool API refuses a tool whose input schema carries anyOf, oneOf or allOf at its
// top level, and one such tool fails the whole request, so a session that exposed it is dead.
// betterstack_create_monitor (2026-12-09) is the worked example: "pass url or scenario_name"
// written as a top-level anyOf of two `required` branches.
describe("McpSchema.foldTopLevelCombinators", () => {
  const monitorSchema: JSONSchema7 = {
    type: "object",
    properties: { url: { type: "string" }, scenario_name: { type: "string" } },
    required: [],
    anyOf: [{ required: ["url"] }, { required: ["scenario_name"] }],
    additionalProperties: false,
  }

  test("a top-level anyOf leaves the schema and becomes a sentence in the description", () => {
    const folded = McpSchema.foldTopLevelCombinators(monitorSchema, "Create a monitor.")

    expect(folded.schema.anyOf).toBeUndefined()
    expect(folded.schema.properties).toEqual(monitorSchema.properties)
    expect(folded.description).toBe("Create a monitor.\n\nPass at least one of: `url`, `scenario_name`.")
  })

  test("a top-level oneOf of required branches asks for exactly one", () => {
    const folded = McpSchema.foldTopLevelCombinators(
      { type: "object", properties: {}, oneOf: [{ required: ["a"] }, { required: ["b", "c"] }] },
      "",
    )

    expect(folded.schema.oneOf).toBeUndefined()
    expect(folded.description).toBe("Pass exactly one of: `a`, `b` + `c`.")
  })

  test("a top-level allOf that only adds required fields is merged into required, losing nothing", () => {
    const folded = McpSchema.foldTopLevelCombinators(
      { type: "object", properties: {}, required: ["a"], allOf: [{ required: ["b"] }, { required: ["a", "c"] }] },
      "Do it.",
    )

    expect(folded.schema.allOf).toBeUndefined()
    expect(folded.schema.required).toEqual(["a", "b", "c"])
    expect(folded.description).toBe("Do it.")
  })

  test("a branch with more than required fields is kept word for word as JSON in the description", () => {
    const branches: JSONSchema7[] = [{ properties: { mode: { const: "x" } }, required: ["x_id"] }, { required: ["y"] }]
    const folded = McpSchema.foldTopLevelCombinators({ type: "object", properties: {}, anyOf: branches }, "Run.")

    expect(folded.schema.anyOf).toBeUndefined()
    expect(folded.description).toBe(
      `Run.\n\nThe arguments must also match at least one of: ${JSON.stringify(branches)}`,
    )
  })

  test("a schema with no top-level combinator comes back unchanged", () => {
    const plain: JSONSchema7 = { type: "object", properties: { a: { anyOf: [{ type: "string" }, { type: "null" }] } } }
    const folded = McpSchema.foldTopLevelCombinators(plain, "Plain.")

    expect(folded.schema).toEqual(plain)
    expect(folded.description).toBe("Plain.")
  })
})

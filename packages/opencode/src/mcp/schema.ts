import type { JSONSchema7 } from "ai"

type JSONSchema7Definition = JSONSchema7 | boolean

/**
 * MCP tool input schemas, made acceptable to every model provider without losing what they say.
 *
 * Anthropic's tool API refuses a tool whose input schema has `anyOf`, `oneOf` or `allOf` at the
 * top level ("input_schema does not support oneOf, allOf, or anyOf at the top level"), and one
 * such tool fails the whole request, so the session that exposed it cannot take another turn.
 * The shape is valid JSON Schema and common in MCP servers: betterstack_create_monitor and
 * betterstack_documentation say "pass url or scenario_name" as a top-level `anyOf` of two
 * `required` branches (2026-12-09), and notion carried the same shape in August 2026.
 *
 * So the combinator is folded out of the schema and into the tool's description, where the model
 * still reads it. The schema only gets looser, never stricter: anything it accepted before, it
 * still accepts, and the server keeps validating the call as it always did.
 */

const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const

type Combinator = (typeof COMBINATORS)[number]

export interface FoldedSchema {
  schema: JSONSchema7
  description: string
}

export function foldTopLevelCombinators(schema: JSONSchema7, description: string): FoldedSchema {
  const presentCombinators = COMBINATORS.filter((combinator) => schema[combinator] !== undefined)
  if (presentCombinators.length === 0) return { schema, description }

  const foldedSchema: JSONSchema7 = { ...schema }
  const sentences: string[] = []
  for (const combinator of presentCombinators) {
    const branches = schema[combinator] ?? []
    delete foldedSchema[combinator]
    const mergedRequired = combinator === "allOf" ? requiredFieldsIfOnlyRequired(branches) : undefined
    if (mergedRequired !== undefined) {
      foldedSchema.required = [...new Set([...(foldedSchema.required ?? []), ...mergedRequired])]
    }
    if (mergedRequired === undefined) sentences.push(describeCombinator(combinator, branches))
  }

  const describedConstraints = sentences.join("\n")
  const foldedDescription = [description, describedConstraints].filter((part) => part.length > 0).join("\n\n")
  return { schema: foldedSchema, description: foldedDescription }
}

/** each branch's required list, when every branch says nothing but `required`; otherwise undefined. */
function requiredListsIfOnlyRequired(branches: JSONSchema7Definition[]): string[][] | undefined {
  const lists = branches.map((branch) => {
    if (typeof branch !== "object" || branch === null) return undefined
    const keys = Object.keys(branch)
    if (keys.length !== 1 || keys[0] !== "required" || !Array.isArray(branch.required)) return undefined
    return branch.required
  })
  if (lists.some((list) => list === undefined)) return undefined
  return lists as string[][]
}

function requiredFieldsIfOnlyRequired(branches: JSONSchema7Definition[]): string[] | undefined {
  return requiredListsIfOnlyRequired(branches)?.flat()
}

function describeCombinator(combinator: Combinator, branches: JSONSchema7Definition[]): string {
  const quantifier = { anyOf: "at least one of", oneOf: "exactly one of", allOf: "all of" }[combinator]
  const requiredLists = requiredListsIfOnlyRequired(branches)
  if (requiredLists !== undefined) {
    const alternatives = requiredLists.map((fields) => fields.map((field) => `\`${field}\``).join(" + "))
    return `Pass ${quantifier}: ${alternatives.join(", ")}.`
  }
  return `The arguments must also match ${quantifier}: ${JSON.stringify(branches)}`
}

export * as McpSchema from "./schema"
